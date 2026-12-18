import { type GroupedMessageItem, type AgentMessage, isToolSequence } from '@/lib/chat-protocol';

type Lifecycle = NonNullable<AgentMessage['lifecycle']>;
export type DisplayLifecycle = Lifecycle & {
  repeats?: {
    count: number;
    lastAt: string;
    occurrences: Pick<Lifecycle, 'eventId' | 'timestamp'>[];
  };
};

export function mergeRepeatedError(messages: GroupedMessageItem[], item: GroupedMessageItem) {
  const previous = messages.at(-1);
  if (
    !previous ||
    isToolSequence(previous) ||
    isToolSequence(item) ||
    previous.source !== item.source ||
    previous.subagentId !== item.subagentId ||
    previous.message?.type !== 'session_lifecycle' ||
    item.message?.type !== 'session_lifecycle'
  ) {
    return false;
  }
  const first: DisplayLifecycle = previous.message.lifecycle;
  const next = item.message.lifecycle;
  if (
    (first.reason !== 'PROVIDER_ERROR' && first.reason !== 'UNEXPECTED_EXIT') ||
    next.kind !== first.kind ||
    next.reason !== first.reason ||
    next.message !== first.message
  ) {
    return false;
  }
  // Only the layout's copy owns this array. Append in place so a long burst
  // takes linear time and the original transcript events stay untouched.
  const occurrences = first.repeats?.occurrences ?? [
    { eventId: first.eventId, timestamp: first.timestamp },
  ];
  occurrences.push({ eventId: next.eventId, timestamp: next.timestamp });
  // Retain the first key so an open disclosure stays open during live updates.
  const lifecycle: DisplayLifecycle = {
    ...first,
    repeats: { count: occurrences.length, lastAt: next.timestamp, occurrences },
  };
  messages[messages.length - 1] = {
    ...previous,
    message: {
      ...previous.message,
      lifecycle,
    },
  };
  return true;
}
