import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { frozenBatchMembers } from '@/backend/services/agent-definition/resources/agent-batch-membership';
import {
  compareSlackTimestamps,
  sameRevisions,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import {
  automationEventHistoryAccessor,
  type EventPosition,
  eventPositionSchema,
} from '@/backend/services/agent-definition/resources/automation-event-history.accessor';
import { cryptoService } from '@/backend/services/crypto.service';
import {
  agentEvaluationFailureSnapshotSchema,
  agentEvaluationSnapshotSchema,
  agentEventPayloadSchema,
  type AgentEventPayload,
} from '@/shared/agent-runtime';
import {
  eventDetailInputSchema,
  eventListInputSchema,
  eventDetailSchema,
  eventPageSchema,
  type EventBatch,
  type EventDecision,
  type EventDetail,
  type EventListInput,
  type EventPage,
  type EventSummary,
} from '@/shared/automation-event-history';
import {
  agentTriggerInputSchema,
  slackCollectionSchema,
} from '@/shared/schemas/agent-definition.schema';
import { evaluationHistoryProjection } from './agent-history-projection';
import { slackMessagePermalink } from './slack/slack-event-message';

type Scan = Awaited<ReturnType<typeof automationEventHistoryAccessor.scan>>;
type Row = Scan['rows'][number];
type Decision = NonNullable<Row['decision']>;
type Batch = NonNullable<Row['batch']>;

// The budget can end on an invisible event. Keep its ID and time out of the
// response, even on pages where no decision qualified.
function pagination(scope: object, cursor?: string) {
  const purpose = JSON.stringify(['automation-events', scope]);
  function encode(position: EventPosition) {
    return cryptoService.encrypt(JSON.stringify({ purpose, position }));
  }
  if (!cursor) {
    return { encode, after: undefined };
  }
  try {
    const schema = z.strictObject({
      purpose: z.literal(purpose),
      position: eventPositionSchema,
    });
    const { position } = schema.parse(JSON.parse(cryptoService.decrypt(cursor)));
    return { encode, after: position };
  } catch {
    throw new ApplicationError('INVALID_INPUT', 'Invalid event history cursor.');
  }
}

function sourceUrl(payload: AgentEventPayload) {
  if (payload.provider === 'GITHUB') {
    return /^[\w-]+\/[\w.-]+$/.test(payload.repositoryFullName) &&
      !/\/\.{1,2}$/.test(payload.repositoryFullName)
      ? `https://github.com/${payload.repositoryFullName}/issues/${payload.issue.number}`
      : null;
  }
  if (!/^[A-Z0-9]+$/.test(payload.channelId)) {
    return null;
  }
  return payload.action === 'message'
    ? slackMessagePermalink(payload.channelId, payload.eventTs, payload.threadTs)
    : slackMessagePermalink(payload.channelId, payload.messageTs, null);
}

const frozenSnapshot = agentEvaluationSnapshotSchema.or(
  agentEvaluationFailureSnapshotSchema.extend({ trigger: agentTriggerInputSchema })
);

function verifiedSource({ connection }: Decision['event'], payload: AgentEventPayload) {
  if (connection.provider !== payload.provider) {
    return false;
  }
  return payload.provider === 'SLACK'
    ? connection.externalId === payload.workspaceId && connection.appId === payload.appId
    : connection.externalId === `gh:${payload.repositoryId}`;
}

function eventSummary(event: Decision['event'], payload: AgentEventPayload): EventSummary {
  return {
    id: event.id,
    provider: payload.provider,
    action: payload.action,
    scopeId: payload.provider === 'SLACK' ? payload.channelId : payload.repositoryId,
    occurredAt: event.occurredAt.toISOString(),
    observedAt: event.observedAt.toISOString(),
    sourceUrl: sourceUrl(payload),
  };
}

function visibleDecision(row: Decision) {
  const event = row.event;
  const payload = agentEventPayloadSchema.safeParse(event.payload).data;
  const snapshot = (
    row.status === 'MATCHED' ? agentEvaluationSnapshotSchema : frozenSnapshot
  ).safeParse(row.configurationSnapshot).data;
  if (
    !payload ||
    !verifiedSource(event, payload) ||
    !snapshot ||
    snapshot.input.eventId !== event.id
  ) {
    return null;
  }
  const { trigger } = snapshot;
  if (trigger.connectionId !== event.connectionId) {
    return null;
  }
  if (payload.provider === 'SLACK') {
    if (
      trigger.type !== (payload.action === 'message' ? 'SLACK_MESSAGE' : 'SLACK_REACTION') ||
      !trigger.config.channelIds.includes(payload.channelId)
    ) {
      return null;
    }
  } else if (
    trigger.type !== 'GITHUB_ISSUE' ||
    !trigger.config.repositoryIds.includes(payload.repositoryId)
  ) {
    return null;
  }
  return {
    event: eventSummary(event, payload),
    decision: {
      agentId: row.agentDefinition.id,
      agentName: row.agentDefinition.name,
      triggerLabel: trigger.description,
      evaluation: evaluationHistoryProjection(row),
    },
  };
}

function visibleBatch(batch: Batch, decision: EventDecision | null) {
  const policy = slackCollectionSchema.safeParse(batch.policy).data;
  if (
    !policy ||
    (batch.status === 'SETTLED' && !decision) ||
    (batch.evaluationId && (!decision || !sameRevisions(decision.evaluation, batch)))
  ) {
    return null;
  }
  const validated = frozenBatchMembers(batch, policy.groupBy);
  if (!validated) {
    return null;
  }
  const members = [];
  for (const { event, position, role, payload } of validated) {
    if (event.payloadExpiresAt <= new Date() || !verifiedSource(event, payload)) {
      return null;
    }
    members.push({
      ts: payload.eventTs,
      summary: eventSummary(event, payload),
      position,
      role,
      receivedAt: event.createdAt.toISOString(),
    });
  }
  const link: Omit<EventBatch, 'role'> = {
    batchId: batch.id,
    agentId: batch.agentDefinition.id,
    agentName: batch.agentDefinition.name,
    status: batch.status === 'SETTLED' ? 'SEALED' : batch.status,
    readyAt: batch.readyAt.toISOString(),
    maximumWaitUntil: batch.maximumAt.toISOString(),
    lastReceivedAt: batch.lastReceivedAt.toISOString(),
    closedAt: batch.closedAt?.toISOString() ?? null,
    closeReason: batch.closeReason,
    members: members
      .sort((a, b) => compareSlackTimestamps(a.ts, b.ts))
      .map(({ summary, role, position, receivedAt }) => ({
        ...summary,
        role,
        position,
        receivedAt,
      })),
    decision,
  };
  return new Map(
    members.map(({ summary, role }) => [summary.id, { event: summary, batch: { ...link, role } }])
  );
}

function validateEvidence({ decision, batch, position }: Row) {
  // Standalone decisions remain inspectable while their own evidence survives pruning.
  // Linking other messages requires unexpired evidence for the entire group.
  const expired =
    position.batch &&
    decision &&
    (decision.expiresAt <= new Date() || decision.event.payloadExpiresAt <= new Date());
  const result = decision && !expired ? visibleDecision(decision) : null;
  return { result, group: batch && visibleBatch(batch, result?.decision ?? null) };
}

type BatchEvidence = Map<Batch, ReturnType<typeof validateEvidence>>;

function visibleEvidence(row: Row, cache?: BatchEvidence) {
  const { batch, position } = row;
  const evidence = (batch && cache?.get(batch)) ?? validateEvidence(row);
  if (batch) {
    cache?.set(batch, evidence);
  }
  const { result, group } = evidence;
  // If members expire independently, only the opener can still rely on its decision.
  return group?.get(position.id) ?? (result?.event.id === position.id ? result : null);
}

function matches(event: EventSummary, filters: EventListInput) {
  return (
    (!filters.provider || event.provider === filters.provider) &&
    (!filters.channelId || (event.provider === 'SLACK' && filters.channelId === event.scopeId)) &&
    (!filters.repositoryId ||
      (event.provider === 'GITHUB' && filters.repositoryId === event.scopeId))
  );
}

export async function listEvents(input: unknown): Promise<EventPage> {
  const { cursor, limit = 25, ...filters } = eventListInputSchema.parse(input);
  const { encode, after } = pagination(filters, cursor);
  const { rows, more } = await automationEventHistoryAccessor.scan(
    filters.projectId,
    undefined,
    after
  );
  const items: EventSummary[] = [];
  // The accessor shares each hydrated batch object only within this scan.
  const batches: BatchEvidence = new Map();
  let last: EventPosition | undefined;
  let nextCursor: string | null = null;
  for (const row of rows) {
    const { position } = row;
    const connectionId = row.batch?.connectionId ?? row.decision?.event.connectionId;
    if (
      (filters.connectionId && filters.connectionId !== connectionId) ||
      items.at(-1)?.id === position.id
    ) {
      continue;
    }
    const event = visibleEvidence(row, batches)?.event;
    if (!event || !matches(event, filters)) {
      continue;
    }
    if (items.length === limit && last) {
      nextCursor = encode(last);
      break;
    }
    items.push(event);
    // An emitted event is complete even if the scan ends midway through it.
    last = { ...position, evidenceId: '' };
  }
  const tail = rows.at(-1)?.position;
  if (!nextCursor && more && tail) {
    nextCursor = encode(last?.id === tail.id ? last : tail);
  }
  return eventPageSchema.parse({ items, nextCursor });
}

export async function eventDetail(input: unknown): Promise<EventDetail> {
  const { cursor, ...scope } = eventDetailInputSchema.parse(input);
  const { encode, after } = pagination(scope, cursor);
  let positionAfter = after;
  const decisions: EventDecision[] = [];
  const batches: EventBatch[] = [];
  let summary: EventSummary | null = null;
  let last: EventPosition | undefined;
  // Only a fully validated extra entry warrants a continuation. Keep
  // moving through this one event when a chunk contains no valid evidence.
  do {
    const { rows, more } = await automationEventHistoryAccessor.scan(
      scope.projectId,
      scope.eventId,
      positionAfter
    );
    for (const row of rows) {
      const evidence = visibleEvidence(row);
      if (!evidence) {
        continue;
      }
      if (decisions.length + batches.length === 25 && last) {
        return eventDetailSchema.parse({
          ...evidence.event,
          decisions,
          batches,
          nextCursor: encode(last),
        });
      }
      summary = evidence.event;
      if ('batch' in evidence) {
        batches.push(evidence.batch);
      } else {
        decisions.push(evidence.decision);
      }
      last = row.position;
    }
    positionAfter = more ? rows.at(-1)?.position : undefined;
  } while (positionAfter);
  if (!summary) {
    throw new ApplicationError('NOT_FOUND', 'Event history unavailable.');
  }
  return eventDetailSchema.parse({ ...summary, decisions, batches, nextCursor: null });
}
