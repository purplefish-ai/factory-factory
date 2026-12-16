import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  type BatchMember,
  type BatchMessage,
  MAX_BATCH_CHARACTERS,
  MAX_BATCH_MEMBERS,
  matchesSlackLiteral,
  partition,
  readyAt,
} from '@/shared/agent-collection';
import type { AdmissionResult, AgentRuntimeReason } from '@/shared/agent-runtime';
import { agentTriggerInputSchema } from '@/shared/schemas/agent-definition.schema';
import { type AgentBatch, type AgentEvent, Prisma } from '@prisma-gen/client';
import { frozenBatchMembers, ordinaryMessage } from './agent-batch-membership';
import { recordOpeningMiss, settlePendingEvaluations } from './agent-evaluation.accessor';
import {
  eventEligibility,
  permanentRuntimeStateReason,
  rawTriggerInput,
  runtimeTriggerInclude,
  sameRevisions,
  triggerRevisions,
  type RuntimeTrigger,
} from './agent-runtime-guards';

const CATCH_UP_PAGE = 25;
type Tx = Prisma.TransactionClient;

export async function cancelUnadmittedBatches(tx: Tx, triggerIds: string[], reason: string) {
  if (triggerIds.length) {
    await cancelBatches(tx, { triggerId: { in: triggerIds } }, reason);
  }
}

/** The ledger lock fences claims and reservation across both updates. */
export async function cancelBatches(
  tx: Tx,
  scope: { id: string } | { triggerId: { in: string[] } },
  reason: string,
  now = new Date()
) {
  const pending: Prisma.AgentBatchWhereInput = {
    ...scope,
    status: { in: ['COLLECTING', 'SEALED'] },
  };
  await settlePendingEvaluations(tx, { batch: pending }, reason);
  // A bulk edit can cancel many partitions. Apply deadlineClosure per row in
  // one statement and preserve any seal that already ended collection.
  const target =
    'id' in scope
      ? Prisma.sql`id = ${scope.id}`
      : Prisma.sql`triggerId IN (${Prisma.join(scope.triggerId.in)})`;
  await tx.$executeRaw`
    UPDATE AgentBatch
    SET status = 'CANCELLED', leaseGeneration = leaseGeneration + 1, leaseExpiresAt = NULL,
        closedAt = CASE
          WHEN status = 'SEALED' THEN closedAt
          WHEN readyAt <= ${now} THEN readyAt
          ELSE ${now} END,
        closeReason = CASE
          WHEN status = 'SEALED' THEN closeReason
          WHEN readyAt > ${now} THEN 'CANCELLED'
          WHEN readyAt >= maximumAt THEN 'MAXIMUM'
          ELSE 'QUIET' END
    WHERE ${target} AND status IN ('COLLECTING', 'SEALED')`;
}

/** Apply the result under the same ledger lock as reservation. Retries retain the lease. */
export async function applyBatchAdmission(tx: Tx, id: string, result: AdmissionResult) {
  if (result.status === 'REJECTED' && result.reason === 'INVALID_STORED_DATA') {
    return cancelBatches(tx, { id }, result.reason);
  }
  if (
    result.status === 'ADMITTED' ||
    result.status === 'COALESCED' ||
    result.reason === 'QUEUE_OVERFLOW'
  ) {
    await tx.agentBatch.update({
      where: { id },
      data: { status: 'SETTLED', leaseExpiresAt: null },
    });
  }
}

// The ledger serializes allocation. Retention pins the connection's events while STARTING.
export async function latestSlackReceipt(tx: Tx, connectionId: string) {
  const latest = await tx.agentEvent.findFirst({
    where: { connectionId, slackReceiptOrder: { not: null } },
    orderBy: { slackReceiptOrder: 'desc' },
    select: { slackReceiptOrder: true },
  });
  return latest?.slackReceiptOrder ?? 0;
}

/** A delayed worker and a new arrival must report the same exclusive boundary. */
export function deadlineClosure(batch: Pick<AgentBatch, 'readyAt' | 'maximumAt'>) {
  return {
    status: 'SEALED',
    closedAt: batch.readyAt,
    closeReason: batch.readyAt >= batch.maximumAt ? 'MAXIMUM' : 'QUIET',
  } as const;
}
function sizeClosure(now: Date) {
  return { status: 'SEALED', closedAt: now, closeReason: 'SIZE' } as const;
}

function collectionSettings(trigger: RuntimeTrigger) {
  const settings = agentTriggerInputSchema.safeParse(rawTriggerInput(trigger)).data;
  return settings?.type === 'SLACK_MESSAGE' && !settings.config.senderIds ? settings.config : null;
}

function memberIneligible(
  trigger: RuntimeTrigger,
  event: AgentEvent,
  message: BatchMessage,
  now: Date
) {
  return trigger.connection?.appId === message.appId
    ? eventEligibility(trigger, event, now)
    : 'SOURCE_IDENTITY_MISMATCH';
}

async function assign(
  tx: Tx,
  trigger: RuntimeTrigger,
  event: AgentEvent,
  message: BatchMessage,
  now: Date
) {
  const settings = collectionSettings(trigger);
  if (
    !settings?.collection ||
    permanentRuntimeStateReason(trigger) ||
    memberIneligible(trigger, event, message, now)
  ) {
    return;
  }
  const policy = settings.collection;
  const scope = {
    triggerId: trigger.id,
    connectionId: event.connectionId,
    ...triggerRevisions(trigger),
    partition: partition(message, policy.groupBy),
  };
  let batch = await tx.agentBatch.findFirst({ where: { ...scope, status: 'COLLECTING' } });
  const length = message.text.length;
  if (batch && (now >= batch.readyAt || batch.characterCount + length > MAX_BATCH_CHARACTERS)) {
    await tx.agentBatch.update({
      where: { id: batch.id },
      data: now >= batch.readyAt ? deadlineClosure(batch) : sizeClosure(now),
    });
    batch = null;
  }
  if (!batch && !matchesSlackLiteral(message, settings.messageContains)) {
    await recordOpeningMiss(tx, trigger, event);
    return;
  }
  const firstReceivedAt = batch?.firstReceivedAt ?? now;
  const memberCount = (batch?.memberCount ?? 0) + 1;
  const characterCount = (batch?.characterCount ?? 0) + length;
  const progress = {
    memberCount,
    characterCount,
    lastReceivedAt: now,
    readyAt: new Date(readyAt(firstReceivedAt.getTime(), now.getTime(), policy)),
    ...(memberCount === MAX_BATCH_MEMBERS || characterCount === MAX_BATCH_CHARACTERS
      ? sizeClosure(now)
      : {}),
  };
  const saved = batch
    ? await tx.agentBatch.update({ where: { id: batch.id }, data: progress })
    : await tx.agentBatch.create({
        data: {
          ...scope,
          ...progress,
          agentDefinitionId: trigger.agentDefinitionId,
          workspaceId: message.workspaceId,
          appId: message.appId,
          channelId: message.channelId,
          policy,
          openingEventId: event.id,
          firstReceivedAt,
          maximumAt: new Date(now.getTime() + policy.maxSeconds * 1000),
        },
      });
  await tx.agentBatchEvent.create({
    data: {
      batchId: saved.id,
      triggerId: trigger.id,
      connectionId: event.connectionId,
      eventId: event.id,
      position: memberCount,
      role: batch ? 'CONTINUATION' : 'TRIGGER',
    },
  });
}

export const batchInclude = {
  trigger: { include: runtimeTriggerInclude },
  agentDefinition: {
    select: {
      triggers: {
        where: { OR: [{ isConfigured: true }, { isConfigured: null }] },
        select: { id: true },
        take: 2,
      },
    },
  },
  members: { orderBy: { position: 'asc' }, include: { event: true }, take: MAX_BATCH_MEMBERS + 1 },
  evaluation: true,
} satisfies Prisma.AgentBatchInclude;
type Batch = Prisma.AgentBatchGetPayload<{ include: typeof batchInclude }>;

/** Recheck the whole sealed input at every handoff, including admission after a restart. */
function validateBatch(batch: Batch, now: Date): BatchMember[] | AgentRuntimeReason {
  const { trigger } = batch;
  const unavailable = permanentRuntimeStateReason(trigger);
  if (unavailable) {
    return unavailable;
  }
  if (!sameRevisions(triggerRevisions(trigger), batch)) {
    return 'STALE_REVISION';
  }
  const settings = collectionSettings(trigger);
  if (
    !settings?.collection ||
    batch.agentDefinition.triggers.length !== 1 ||
    !isDeepStrictEqual(settings.collection, batch.policy) ||
    (batch.evaluation && !sameRevisions(batch.evaluation, batch))
  ) {
    return 'INVALID_STORED_DATA';
  }
  const members = frozenBatchMembers(batch, settings.collection.groupBy);
  if (!members) {
    return 'INVALID_STORED_DATA';
  }
  const messages: BatchMember[] = [];
  for (const { event, role, payload } of members) {
    if (role === 'TRIGGER' && !matchesSlackLiteral(payload, settings.messageContains)) {
      return 'INVALID_STORED_DATA';
    }
    const reason = memberIneligible(trigger, event, payload, now);
    if (reason) {
      return reason;
    }
    messages.push({ id: event.id, role, payload });
  }
  return messages;
}

export async function validateOrCancelBatch(tx: Tx, batch: Batch, now: Date) {
  const result = validateBatch(batch, now);
  if (typeof result === 'string') {
    await cancelBatches(tx, { id: batch.id }, result, now);
    return null;
  }
  return result;
}

export async function leasedBatch(
  tx: Tx,
  lease: { id: string; leaseGeneration: number },
  now: Date
) {
  const batch = await tx.agentBatch.findUnique({
    where: {
      id: lease.id,
      status: 'SEALED',
      leaseGeneration: lease.leaseGeneration,
      leaseExpiresAt: { gt: now },
    },
    include: batchInclude,
  });
  return batch && (await validateOrCancelBatch(tx, batch, now)) ? batch : null;
}

/** Called once per new message, inside the locked ingest transaction. */
export async function collectSlackMessage(tx: Tx, event: AgentEvent, now: Date): Promise<void> {
  const message = ordinaryMessage(event);
  if (!message) {
    return;
  }
  const ids = z.array(z.object({ id: z.string() })).parse(
    await tx.$queryRaw`
    SELECT t.id FROM AgentTrigger t
    WHERE t.connectionId = ${event.connectionId} AND t.type = 'SLACK_MESSAGE'
      AND t.isConfigured = 1 AND t.isEnabled = 1 AND t.activationState = 'ACTIVE'
      AND CASE WHEN json_valid(t.config, 9) THEN
        json_type(t.config, '$.collection') = 'object' AND EXISTS (
          SELECT 1 FROM json_each(t.config, '$.channelIds') WHERE value = ${message.channelId}
        ) ELSE 0 END
      AND NOT EXISTS (
        SELECT 1 FROM AgentTrigger other WHERE other.agentDefinitionId = t.agentDefinitionId
          AND other.id != t.id AND other.isConfigured IS NOT 0
      )`
  );
  if (!ids.length) {
    return;
  }
  const triggers = await tx.agentTrigger.findMany({
    where: { id: { in: ids.map(({ id }) => id) } },
    include: runtimeTriggerInclude,
  });
  for (const trigger of triggers) {
    await assign(tx, trigger, event, message, now);
  }
}

/** Replay only this verified generation. Leave it STARTING until caught up under the same lock. */
export async function collectVerifiedPage(
  tx: Tx,
  trigger: RuntimeTrigger & { connectionId: string },
  cursor: number,
  limit = CATCH_UP_PAGE
) {
  const events = await tx.agentEvent.findMany({
    where: { connectionId: trigger.connectionId, slackReceiptOrder: { gt: cursor } },
    orderBy: { slackReceiptOrder: 'asc' },
    take: limit + 1,
  });
  const page = events.slice(0, limit);
  for (const event of page) {
    const message = ordinaryMessage(event);
    if (message) {
      await assign(tx, trigger, event, message, event.createdAt);
    }
  }
  return events.length > limit ? page.at(-1)?.slackReceiptOrder : null;
}
