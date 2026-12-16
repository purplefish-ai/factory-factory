import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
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
  type EventDecision,
  type EventDetail,
  type EventListInput,
  type EventPage,
  type EventSummary,
} from '@/shared/automation-event-history';
import { agentTriggerInputSchema } from '@/shared/schemas/agent-definition.schema';
import { evaluationHistoryProjection } from './agent-history-projection';
import { slackMessagePermalink } from './slack/slack-event-message';

type Scan = Awaited<ReturnType<typeof automationEventHistoryAccessor.scan>>;
type Decision = NonNullable<Scan['rows'][number]['decision']>;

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

function visibleSummary(row: Decision): EventSummary | null {
  const event = row.event;
  const parsed = agentEventPayloadSchema.safeParse(event.payload);
  const snapshot = (
    row.status === 'MATCHED' ? agentEvaluationSnapshotSchema : frozenSnapshot
  ).safeParse(row.configurationSnapshot);
  if (!parsed.success || !snapshot.success || snapshot.data.input.eventId !== event.id) {
    return null;
  }
  const { trigger } = snapshot.data;
  const payload = parsed.data;
  const connection = event.connection;
  if (trigger.connectionId !== event.connectionId || connection.provider !== payload.provider) {
    return null;
  }
  if (payload.provider === 'SLACK') {
    if (
      connection.externalId !== payload.workspaceId ||
      connection.appId !== payload.appId ||
      trigger.type !== (payload.action === 'message' ? 'SLACK_MESSAGE' : 'SLACK_REACTION') ||
      !trigger.config.channelIds.includes(payload.channelId)
    ) {
      return null;
    }
  } else if (
    connection.externalId !== `gh:${payload.repositoryId}` ||
    trigger.type !== 'GITHUB_ISSUE' ||
    !trigger.config.repositoryIds.includes(payload.repositoryId)
  ) {
    return null;
  }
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
  let last: EventPosition | undefined;
  let nextCursor: string | null = null;
  for (const { decision, position } of rows) {
    if (
      !decision ||
      (filters.connectionId && filters.connectionId !== decision.event.connectionId) ||
      items.at(-1)?.id === position.id
    ) {
      continue;
    }
    const event = visibleSummary(decision);
    if (!event || !matches(event, filters)) {
      continue;
    }
    if (items.length === limit && last) {
      nextCursor = encode(last);
      break;
    }
    items.push(event);
    // An emitted event is complete even if the scan ends midway through it.
    last = { ...position, decisionId: '' };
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
  let summary: EventSummary | null = null;
  let last: EventPosition | undefined;
  // Only a fully validated extra decision warrants a continuation. Keep
  // moving through this one event when a chunk contains no valid evidence.
  do {
    const { rows, more } = await automationEventHistoryAccessor.scan(
      scope.projectId,
      scope.eventId,
      positionAfter
    );
    for (const { position, decision } of rows) {
      if (!decision) {
        continue;
      }
      const event = visibleSummary(decision);
      if (!event) {
        continue;
      }
      if (decisions.length === 25 && last) {
        return eventDetailSchema.parse({ ...event, decisions, nextCursor: encode(last) });
      }
      summary = event;
      decisions.push({
        agentId: decision.agentDefinition.id,
        agentName: decision.agentDefinition.name,
        evaluation: evaluationHistoryProjection(decision),
      });
      last = position;
    }
    positionAfter = more ? rows.at(-1)?.position : undefined;
  } while (positionAfter);
  if (!summary) {
    throw new ApplicationError('NOT_FOUND', 'Event history unavailable.');
  }
  return eventDetailSchema.parse({ ...summary, decisions, nextCursor: null });
}
