import { type GroupedMessageItem, type AgentMessage, isToolSequence } from '@/lib/chat-protocol';

export type DisplayLifecycle = NonNullable<AgentMessage['lifecycle']> & {
  repeats?: { count: number; lastAt: string };
};

export function mergeRepeatedError(messages: GroupedMessageItem[], item: GroupedMessageItem) {
  const previous = messages.at(-1);
  if (
    !previous ||
    isToolSequence(previous) ||
    isToolSequence(item) ||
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
  // Retain the first key so an open disclosure stays open during live updates.
  const lifecycle: DisplayLifecycle = {
    ...first,
    repeats: { count: (first.repeats?.count ?? 1) + 1, lastAt: next.timestamp },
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
