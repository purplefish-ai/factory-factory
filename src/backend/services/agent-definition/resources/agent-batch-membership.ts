import {
  isOrdinarySlackMessage,
  MAX_BATCH_CHARACTERS,
  MAX_BATCH_MEMBERS,
  partition,
  type SlackCollection,
} from '@/shared/agent-collection';
import { agentEventPayloadSchema } from '@/shared/agent-runtime';
import type { AgentBatch, AgentBatchEvent, AgentEvent } from '@prisma-gen/client';

export function ordinaryMessage(event: Pick<AgentEvent, 'payload'>) {
  const payload = agentEventPayloadSchema.safeParse(event.payload).data;
  return payload?.provider === 'SLACK' &&
    payload.action === 'message' &&
    isOrdinarySlackMessage(payload)
    ? payload
    : null;
}

type Member<Event> = Pick<AgentBatchEvent, 'position' | 'role'> & { event: Event };

/** Check the receipt-ordered group independently of current activation or history access. */
export function frozenBatchMembers<
  Event extends Pick<AgentEvent, 'id' | 'connectionId' | 'payload'>,
>(batch: AgentBatch & { members: Member<Event>[] }, groupBy: SlackCollection['groupBy']) {
  const { members } = batch;
  if (
    members.length !== batch.memberCount ||
    members.length > MAX_BATCH_MEMBERS ||
    members[0]?.event.id !== batch.openingEventId
  ) {
    return null;
  }
  const validated = [];
  let characters = 0;
  for (const [index, { event, position, role }] of members.entries()) {
    const payload = ordinaryMessage(event);
    if (
      !payload ||
      position !== index + 1 ||
      role !== (index === 0 ? 'TRIGGER' : 'CONTINUATION') ||
      event.connectionId !== batch.connectionId ||
      payload.workspaceId !== batch.workspaceId ||
      payload.appId !== batch.appId ||
      payload.channelId !== batch.channelId ||
      partition(payload, groupBy) !== batch.partition
    ) {
      return null;
    }
    characters += payload.text.length;
    validated.push({ event, position, role, payload });
  }
  return characters === batch.characterCount && characters <= MAX_BATCH_CHARACTERS
    ? validated
    : null;
}
