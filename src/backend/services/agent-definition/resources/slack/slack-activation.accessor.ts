import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ApplicationError } from '@/backend/lib/application-error';
import {
  activationSourceHealth,
  failStartingInTransaction,
  permitsPending,
  type StartingTrigger,
} from '@/backend/services/agent-definition/resources/agent-activation-fences';
import {
  cancelUnadmittedBatches,
  collectVerifiedPage,
  latestSlackReceipt,
} from '@/backend/services/agent-definition/resources/agent-batch.accessor';
import { ledgerTransaction } from '@/backend/services/agent-definition/resources/agent-ledger-transaction';
import {
  compareSlackTimestamps,
  runtimeTriggerInclude,
  type RuntimeTrigger,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { collectionFor } from '@/shared/agent-collection';
import type { AgentPausedReasonCode } from '@/shared/agent-management';
import {
  agentActivationBoundarySchema,
  agentEventPayloadSchema,
  agentSlackPendingActivationSchema,
  type AgentSlackPendingActivation,
} from '@/shared/agent-runtime';
import { agentTriggerInputSchema } from '@/shared/schemas/agent-definition.schema';
import { Prisma, type AgentEvent, type AgentTrigger } from '@prisma-gen/client';
import { assertSlackCollectionSupported } from './slack-collection-gate';
import {
  createSlackVerificationCode,
  isSlackVerificationFor,
  isSlackVerificationRoot,
} from './slack-verification';

type Tx = Prisma.TransactionClient;
/** The workspace and app Enable validated for one Slack connection. */
export type SlackActivationSource = { connectionId: string; workspaceId: string; appId: string };
export type SlackActivationOutcome = 'ACTIVATED' | 'WAITING' | 'PAUSED' | 'GONE';
const MAX_CHANNELS = 100;
const candidateIds = z.array(z.object({ id: z.string() }));

/** The connection must still be the workspace and app Enable validated, with both tokens. */
async function assertSlackSource(tx: Tx, source: SlackActivationSource) {
  const connection = await tx.agentConnection.findUnique({ where: { id: source.connectionId } });
  if (!(
    connection?.provider === 'SLACK' &&
    connection.isEnabled &&
    connection.credentialsEncrypted &&
    connection.appCredentialsEncrypted &&
    connection.externalId === source.workspaceId &&
    connection.appId === source.appId
  )) {
    throw new ApplicationError('CONFLICT', 'The Slack source changed. Retry.');
  }
}

/**
 * Moves a Slack trigger to a fresh STARTING generation that waits for a test
 * message in each selected channel. The code, expected workspace and app, and
 * revisions are stored here, before the listener opens for this trigger.
 */
async function startSlackTrigger(
  tx: Tx,
  trigger: AgentTrigger,
  input: {
    definitionRevision: number;
    source: SlackActivationSource;
    sourceNames: Record<string, string>;
    startedAt: Date;
    expiresAt: Date;
  }
) {
  await assertSlackSource(tx, input.source);
  const settings = agentTriggerInputSchema.safeParse({
    type: trigger.type,
    description: trigger.description,
    filterInstructions: trigger.filterInstructions,
    isEnabled: false,
    connectionId: trigger.connectionId,
    config: trigger.config,
  });
  if (
    !settings.success ||
    (settings.data.type !== 'SLACK_MESSAGE' && settings.data.type !== 'SLACK_REACTION') ||
    settings.data.connectionId !== input.source.connectionId
  ) {
    throw new ApplicationError('CONFLICT', 'The automation triggers changed. Retry.');
  }
  assertSlackCollectionSupported([settings.data]);
  const channelIds = [...new Set(settings.data.config.channelIds)];
  if (channelIds.length > MAX_CHANNELS) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      `A Slack trigger can verify at most ${MAX_CHANNELS} channels.`
    );
  }
  const generation = trigger.activationGeneration + 1;
  // A new verification challenge can replace an older generation without an explicit pause.
  await cancelUnadmittedBatches(tx, [trigger.id], 'STALE_REVISION');
  const pending: AgentSlackPendingActivation = {
    version: 1,
    provider: 'SLACK',
    activationGeneration: generation,
    definitionRevision: input.definitionRevision,
    triggerRevision: trigger.triggerRevision,
    connectionId: input.source.connectionId,
    expiresAt: input.expiresAt.toISOString(),
    workspaceId: input.source.workspaceId,
    appId: input.source.appId,
    nonce: createSlackVerificationCode(),
    ...(collectionFor(settings.data)
      ? { receiptCursor: await latestSlackReceipt(tx, input.source.connectionId) }
      : {}),
    ...(settings.data.type === 'SLACK_REACTION'
      ? {
          reaction: {
            emoji: settings.data.config.emoji,
            startedAt: input.startedAt.toISOString(),
            reactorIds: settings.data.config.reactorIds,
          },
        }
      : {}),
    channels: channelIds.map((channelId) => ({
      channelId,
      name: input.sourceNames[`${input.source.connectionId}:${channelId}`] ?? null,
      eventTs: null,
    })),
  };
  await tx.agentTrigger.update({
    where: { id: trigger.id },
    data: {
      isEnabled: false,
      activationState: 'STARTING',
      activationGeneration: generation,
      activationBoundary: Prisma.DbNull,
      pendingActivation: agentSlackPendingActivationSchema.parse(pending),
      pausedReasonCode: null,
    },
  });
}

async function listStartingSlack(): Promise<StartingTrigger[]> {
  // A plain read: completion rechecks each generation under the ledger lock.
  const rows = await prisma.agentTrigger.findMany({
    where: {
      activationState: 'STARTING',
      type: { in: ['SLACK_MESSAGE', 'SLACK_REACTION'] },
      connectionId: { not: null },
    },
    orderBy: { id: 'asc' },
    select: { id: true, connectionId: true, activationGeneration: true },
  });
  return rows.flatMap((row) =>
    row.connectionId
      ? [
          {
            triggerId: row.id,
            connectionId: row.connectionId,
            generation: row.activationGeneration,
          },
        ]
      : []
  );
}

/** Why this generation must return to PAUSED now, or undefined while it can still complete. */
function pauseReason(
  row: RuntimeTrigger,
  pending: AgentSlackPendingActivation
): AgentPausedReasonCode | null | undefined {
  const health = activationSourceHealth(row);
  if (health === 'RECOVERY_REQUIRED') {
    return 'SOURCE_RECOVERY_REQUIRED';
  }
  const connection = row.connection;
  if (
    health === 'INVALID' ||
    !(
      connection?.provider === 'SLACK' &&
      connection.isEnabled &&
      connection.credentialsEncrypted &&
      connection.appCredentialsEncrypted &&
      connection.externalId === pending.workspaceId &&
      connection.appId === pending.appId
    )
  ) {
    return 'SOURCE_ERROR';
  }
  return permitsPending(row, pending) ? undefined : null;
}

/**
 * The test message for this code: an ordinary root message from a person, with
 * no subtype, in a pending channel of the expected workspace and app, observed
 * inside the window. Stricter than trigger matching on purpose.
 */
function verifiedChannel(event: AgentEvent, pending: AgentSlackPendingActivation) {
  const parsed = agentEventPayloadSchema.safeParse(event.payload);
  if (!(parsed.success && isSlackVerificationRoot(parsed.data))) {
    return null;
  }
  const payload = parsed.data;
  const channel = pending.channels.find((entry) => entry.channelId === payload.channelId);
  const accepted =
    event.connectionId === pending.connectionId &&
    channel?.eventTs === null &&
    payload.workspaceId === pending.workspaceId &&
    payload.appId === pending.appId &&
    event.observedAt.getTime() <= Date.parse(pending.expiresAt) &&
    (!pending.reaction || inReactionWindow(event.observedAt, pending)) &&
    isSlackVerificationFor(payload.text, pending.nonce);
  return accepted ? { channelId: payload.channelId, eventTs: payload.eventTs } : null;
}

function inReactionWindow(observedAt: Date, pending: AgentSlackPendingActivation) {
  const start = pending.reaction && Date.parse(pending.reaction.startedAt);
  const end = Date.parse(pending.expiresAt);
  return start !== undefined && observedAt.getTime() >= start && observedAt.getTime() <= end;
}

/** A reference-only reaction proves the exact challenged root. No Slack call is made in the lock. */
async function verifyReactions(
  tx: Tx,
  pending: AgentSlackPendingActivation,
  roots: Map<string, string[]>
) {
  const earliest = new Map<string, string>();
  if (!pending.reaction) {
    return earliest;
  }
  for (const [channelId, targets] of roots) {
    const eventTs = await earliestReaction(tx, pending, pending.reaction, channelId, targets);
    if (eventTs) {
      earliest.set(channelId, eventTs);
    }
  }
  return earliest;
}
async function earliestReaction(
  tx: Tx,
  pending: AgentSlackPendingActivation,
  reaction: NonNullable<AgentSlackPendingActivation['reaction']>,
  channelId: string,
  targets: string[]
) {
  const allowed = reaction.reactorIds
    ? Prisma.sql`AND json_extract(payload, '$.actorId') IN (${Prisma.join(reaction.reactorIds)})`
    : Prisma.empty;
  const rows = candidateIds.parse(
    await tx.$queryRaw`
    SELECT id, json_extract(payload, '$.reactionTs') AS reactionTs FROM AgentEvent
    WHERE connectionId = ${pending.connectionId} AND payload IS NOT NULL
      AND observedAt >= ${reaction.startedAt} AND observedAt <= ${pending.expiresAt}
      AND json_extract(payload, '$.action') = 'reaction_added'
      AND json_extract(payload, '$.appId') = ${pending.appId}
      AND json_extract(payload, '$.workspaceId') = ${pending.workspaceId}
      AND json_extract(payload, '$.channelId') = ${channelId}
      AND json_extract(payload, '$.emoji') = ${reaction.emoji}
      AND json_extract(payload, '$.messageTs') IN (${Prisma.join(targets)})
      ${allowed}
    ORDER BY
      substr('00000000000000000000' || substr(reactionTs, 1, instr(reactionTs, '.') - 1), -20),
      substr(substr(reactionTs, instr(reactionTs, '.') + 1) || '00000000000000000000', 1, 20),
      id
    LIMIT 100
  `
  );
  const events = await tx.agentEvent.findMany({ where: { id: { in: rows.map(({ id }) => id) } } });
  let earliest: string | undefined;
  for (const event of events) {
    const eventTs = verifiedReactionTimestamp(event, pending);
    if (eventTs && (!earliest || compareSlackTimestamps(eventTs, earliest) < 0)) {
      earliest = eventTs;
    }
  }
  return earliest;
}
function verifiedReactionTimestamp(event: AgentEvent, pending: AgentSlackPendingActivation) {
  const parsed = agentEventPayloadSchema.safeParse(event.payload);
  if (
    !parsed.success ||
    parsed.data.provider !== 'SLACK' ||
    parsed.data.action !== 'reaction_added'
  ) {
    return null;
  }
  const { reactionTs, messageTs } = parsed.data;
  return compareSlackTimestamps(reactionTs, messageTs) >= 0 &&
    inReactionWindow(event.observedAt, pending)
    ? reactionTs
    : null;
}

/** Records the earliest matching test message as each still-pending channel's boundary. */
async function verifyChannels(tx: Tx, pending: AgentSlackPendingActivation) {
  // One bounded lookup per pending channel, so a busy channel cannot crowd out another. The code
  // is unique to this generation; verifiedChannel applies every rule exactly afterwards.
  const ids: string[] = [];
  for (const channel of pending.channels.filter((entry) => entry.eventTs === null)) {
    const rows = candidateIds.parse(
      await tx.$queryRaw`
        SELECT id FROM AgentEvent
        WHERE connectionId = ${pending.connectionId} AND payload IS NOT NULL
          AND json_extract(payload, '$.channelId') = ${channel.channelId}
          AND json_extract(payload, '$.actorType') = 'HUMAN'
          AND json_extract(payload, '$.subtype') IS NULL
          AND json_extract(payload, '$.threadTs') IS NULL
          AND instr(lower(json_extract(payload, '$.text')), ${pending.nonce}) > 0
        ORDER BY observedAt, id LIMIT 100`
    );
    ids.push(...rows.map((row) => row.id));
  }
  const events = await tx.agentEvent.findMany({ where: { id: { in: ids } } });
  let earliest = new Map<string, string>();
  const candidateRoots = new Map<string, string[]>();
  for (const event of events) {
    const match = verifiedChannel(event, pending);
    if (match && pending.reaction) {
      const channel = candidateRoots.get(match.channelId) ?? [];
      channel.push(match.eventTs);
      candidateRoots.set(match.channelId, channel);
      continue;
    }
    const current = match && earliest.get(match.channelId);
    if (match && (!current || compareSlackTimestamps(match.eventTs, current) < 0)) {
      earliest.set(match.channelId, match.eventTs);
    }
  }
  if (pending.reaction) {
    earliest = await verifyReactions(tx, pending, candidateRoots);
  }
  return {
    changed: earliest.size > 0,
    channels: pending.channels.map((channel) => ({
      ...channel,
      eventTs: channel.eventTs ?? earliest.get(channel.channelId) ?? null,
    })),
  };
}

function validatePending(
  row: RuntimeTrigger
): { pending: AgentSlackPendingActivation } | { reason: AgentPausedReasonCode | null } {
  const pending = agentSlackPendingActivationSchema.safeParse(row.pendingActivation).data;
  if (!pending || pending.activationGeneration !== row.activationGeneration) {
    return { reason: 'ACTIVATION_EXPIRED' };
  }
  if ((row.type === 'SLACK_REACTION') !== Boolean(pending.reaction)) {
    return { reason: 'SOURCE_ERROR' };
  }
  const reason = pauseReason(row, pending);
  return reason === undefined ? { pending } : { reason };
}

/**
 * Applies test messages that arrived for one STARTING generation, then activates
 * it once every selected channel is verified, in one transaction that rechecks
 * everything that permits it. Messages observed after the window never count;
 * an unverified generation past its window returns to PAUSED.
 */
async function completeSlack(trigger: StartingTrigger, now: Date): Promise<SlackActivationOutcome> {
  return await ledgerTransaction(async (tx) => {
    const row = await tx.agentTrigger.findUnique({
      where: { id: trigger.triggerId },
      include: runtimeTriggerInclude,
    });
    if (row?.activationState !== 'STARTING' || row.activationGeneration !== trigger.generation) {
      return 'GONE';
    }
    const validation = validatePending(row);
    if ('reason' in validation) {
      await failStartingInTransaction(tx, trigger, validation.reason);
      return 'PAUSED';
    }
    return completeVerifiedChannels(tx, trigger, row, validation.pending, now);
  });
}

async function completeVerifiedChannels(
  tx: Tx,
  trigger: StartingTrigger,
  row: RuntimeTrigger,
  pending: AgentSlackPendingActivation,
  now: Date
): Promise<SlackActivationOutcome> {
  const { changed, channels } = await verifyChannels(tx, pending);
  if (channels.every((channel) => channel.eventTs !== null)) {
    return activateVerified(tx, row, { ...pending, channels });
  }
  if (Date.parse(pending.expiresAt) <= now.getTime()) {
    await failStartingInTransaction(tx, trigger, 'ACTIVATION_EXPIRED');
    return 'PAUSED';
  }
  if (changed) {
    await tx.agentTrigger.update({
      where: { id: trigger.triggerId },
      data: {
        pendingActivation: agentSlackPendingActivationSchema.parse({ ...pending, channels }),
      },
    });
  }
  return 'WAITING';
}

/**
 * For each new receipt, process the oldest outstanding one on this connection.
 * Once verified, the backlog cannot grow between activation passes.
 */
async function advanceVerified(tx: Tx, connectionId: string) {
  const starting = await tx.agentTrigger.findMany({
    where: { connectionId, type: 'SLACK_MESSAGE', activationState: 'STARTING', isConfigured: true },
    include: runtimeTriggerInclude,
  });
  for (const row of starting) {
    const validation = validatePending(row);
    if ('reason' in validation) {
      continue;
    }
    const { pending } = validation;
    if (
      pending.receiptCursor === undefined ||
      pending.channels.some((channel) => channel.eventTs === null)
    ) {
      continue;
    }
    await activateVerified(tx, row, pending, 1);
  }
}

async function activateVerified(
  tx: Tx,
  row: RuntimeTrigger,
  pending: AgentSlackPendingActivation,
  limit?: number
): Promise<SlackActivationOutcome> {
  const boundary = agentActivationBoundarySchema.parse({
    provider: 'SLACK',
    workspaceId: pending.workspaceId,
    appId: pending.appId,
    channels: pending.channels.map(({ channelId, eventTs }) => ({ channelId, eventTs })),
  });
  const active = {
    isEnabled: true,
    activationState: 'ACTIVE',
    activationBoundary: boundary,
  } as const;
  if (pending.receiptCursor !== undefined) {
    const receiptCursor = await collectVerifiedPage(
      tx,
      { ...row, ...active, connectionId: pending.connectionId },
      pending.receiptCursor,
      limit
    );
    if (receiptCursor != null) {
      await tx.agentTrigger.update({
        where: { id: row.id },
        data: { pendingActivation: { ...pending, receiptCursor } },
      });
      return 'WAITING';
    }
  }
  await tx.agentTrigger.update({
    where: { id: row.id },
    data: {
      ...active,
      pendingActivation: Prisma.DbNull,
      pausedReasonCode: null,
    },
  });
  return 'ACTIVATED';
}

export const slackActivationAccessor = {
  advanceVerified,
  start: startSlackTrigger,
  listStarting: listStartingSlack,
  complete: completeSlack,
};
