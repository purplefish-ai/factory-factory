import { DEFAULT_RENDERER_TRANSCRIPT_LIMIT, QUEUED_MESSAGE_ORDER_BASE } from './constants';
import type { AgentContentItem } from './content';
import type { AgentMessage, ChatMessage } from './messages';
import type { QueuedMessage } from './queued';

function hasContentType(
  content: NonNullable<AgentMessage['message']>['content'],
  type: AgentContentItem['type']
): boolean {
  return Array.isArray(content) && content.some((item) => item.type === type);
}

function isToolResultMessage(message: AgentMessage): boolean {
  if (message.type === 'stream_event') {
    return (
      message.event?.type === 'content_block_start' &&
      message.event.content_block.type === 'tool_result'
    );
  }

  return message.message ? hasContentType(message.message.content, 'tool_result') : false;
}

function isStreamFragment(message: AgentMessage): boolean {
  return message.type === 'stream_event' && message.event?.type !== 'content_block_start';
}

/** Whether a trimmed renderer window may start at `message`. */
export function isSafeRendererWindowStart(message: ChatMessage): boolean {
  if (message.source === 'user') {
    return true;
  }

  if (!message.message) {
    return false;
  }

  return !(isToolResultMessage(message.message) || isStreamFragment(message.message));
}

export function hasTranscriptOrder(message: ChatMessage): boolean {
  return (
    message.order >= 0 ||
    message.message?.type === 'session_lifecycle' ||
    message.message?.type === 'session_notice' ||
    message.message?.type === 'question_response'
  );
}

/** Render the queue in position order until dispatch assigns transcript orders. */
export function queuedMessagePlaceholder(
  { id, text, attachments, timestamp }: QueuedMessage,
  position = 0
): ChatMessage {
  return {
    id,
    source: 'user',
    text,
    attachments,
    timestamp,
    order: QUEUED_MESSAGE_ORDER_BASE + position,
  };
}

function rendererSortOrder(message: ChatMessage): number {
  return hasTranscriptOrder(message) ? message.order : Number.POSITIVE_INFINITY;
}

export function compareTranscriptMessageOrder(left: ChatMessage, right: ChatMessage): number {
  const leftOrder = rendererSortOrder(left);
  const rightOrder = rendererSortOrder(right);
  if (leftOrder === rightOrder) {
    return 0;
  }
  return leftOrder < rightOrder ? -1 : 1;
}

export function trimTranscriptForRenderer(
  messages: ChatMessage[],
  limit = DEFAULT_RENDERER_TRANSCRIPT_LIMIT
): ChatMessage[] {
  const isOrdered = messages.every(
    (message, index) =>
      index === 0 || compareTranscriptMessageOrder(messages[index - 1] ?? message, message) <= 0
  );
  const sortedMessages = isOrdered ? messages : [...messages].sort(compareTranscriptMessageOrder);
  if (sortedMessages.length <= limit) {
    return sortedMessages;
  }

  const windowStart = Math.max(0, sortedMessages.length - limit);
  const safeStart = sortedMessages.findIndex(
    (message, index) => index >= windowStart && isSafeRendererWindowStart(message)
  );

  if (safeStart === -1) {
    return sortedMessages.slice(windowStart);
  }

  return sortedMessages.slice(safeStart);
}
