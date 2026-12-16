import { z } from 'zod';
import {
  type BatchMessage,
  isOrdinarySlackMessage,
  matchesSlackLiteral,
  partition,
  readyAt,
} from '@/shared/agent-collection';
import { agentEventPayloadSchema } from '@/shared/agent-runtime';
import { agentTriggerInputSchema } from '@/shared/schemas/agent-definition.schema';
import type { AgentBatch, AgentEvent, Prisma } from '@prisma-gen/client';
import { recordOpeningMiss } from './agent-evaluation.accessor';
import {
  eventEligibility,
  permanentRuntimeStateReason,
  rawTriggerInput,
  runtimeTriggerInclude,
  triggerRevisions,
  type RuntimeTrigger,
} from './agent-runtime-guards';

const MAX_MEMBERS = 25;
const MAX_CHARACTERS = 100_000;
const CATCH_UP_PAGE = 25;
type Tx = Prisma.TransactionClient;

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

async function assign(
  tx: Tx,
  trigger: RuntimeTrigger,
  event: AgentEvent,
  message: BatchMessage,
  now: Date
) {
  const settings = agentTriggerInputSchema.safeParse(rawTriggerInput(trigger)).data;
  if (
    settings?.type !== 'SLACK_MESSAGE' ||
    !settings.config.collection ||
    settings.config.senderIds ||
    trigger.connection?.appId !== message.appId ||
    permanentRuntimeStateReason(trigger) ||
    eventEligibility(trigger, event, now)
  ) {
    return;
  }
  const policy = settings.config.collection;
  const scope = {
    triggerId: trigger.id,
    connectionId: event.connectionId,
    ...triggerRevisions(trigger),
    partition: partition(message, policy.groupBy),
  };
  let batch = await tx.agentBatch.findFirst({ where: { ...scope, status: 'COLLECTING' } });
  const length = message.text.length;
  if (batch && (now >= batch.readyAt || batch.characterCount + length > MAX_CHARACTERS)) {
    await tx.agentBatch.update({
      where: { id: batch.id },
      data: now >= batch.readyAt ? deadlineClosure(batch) : sizeClosure(now),
    });
    batch = null;
  }
  if (!batch && !matchesSlackLiteral(message, settings.config.messageContains)) {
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
    ...(memberCount === MAX_MEMBERS || characterCount === MAX_CHARACTERS ? sizeClosure(now) : {}),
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

function ordinaryMessage(event: AgentEvent) {
  const payload = agentEventPayloadSchema.safeParse(event.payload).data;
  return payload?.provider === 'SLACK' &&
    payload.action === 'message' &&
    isOrdinarySlackMessage(payload)
    ? payload
    : null;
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
