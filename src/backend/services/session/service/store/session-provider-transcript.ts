import type { AgentMessage, ChatMessage } from '@/shared/acp-protocol';
import type { SessionUpdate } from '@/shared/acp-protocol/sdk-types';
import type { SessionPublisher } from './session-publisher';
import type { SessionStore } from './session-store.types';
import { removeTranscriptMessageById, upsertTranscriptMessage } from './session-transcript';

export type ProviderDirectedMessage = {
  providerSessionId: string;
  update: Extract<SessionUpdate, { sessionUpdate: 'session_message' | 'session_message_chunk' }>;
  replayed?: WeakSet<ChatMessage>;
};

function currentMessage(store: SessionStore, id: string): ChatMessage | undefined {
  const index = store.transcriptIdToIndex.get(id);
  return index === undefined ? undefined : store.transcript[index];
}

function publishProviderMessage(
  store: SessionStore,
  publisher: SessionPublisher,
  id: string,
  message: AgentMessage,
  now: () => string,
  existing: ChatMessage | undefined
): ChatMessage {
  const timestamp = existing?.timestamp ?? now();
  const order = existing?.order ?? store.nextOrder++;
  const data = { ...message, timestamp };
  const row = { id, source: 'agent' as const, message: data, timestamp, order };
  upsertTranscriptMessage(store, row);
  publisher.emitDelta(store.sessionId, { type: 'agent_message', data, messageId: id, order });
  return row;
}

export function recordProviderNotice(
  store: SessionStore,
  publisher: SessionPublisher,
  message: Extract<AgentMessage, { type: 'session_notice' }>,
  resolving: boolean,
  now: () => string
): boolean {
  const id = `provider-notice:${message.notice.id}`;
  const existing = currentMessage(store, id);
  const previous =
    existing?.message?.type === 'session_notice' ? existing.message.notice : undefined;
  const currentRetry =
    previous?.reconnect === 'retrying' && previous.revision === message.notice.revision;
  if (resolving ? !currentRetry : previous && previous.revision >= message.notice.revision) {
    return false;
  }
  publishProviderMessage(store, publisher, id, message, now, existing);
  return true;
}

const MAX_DIRECTED_MESSAGE_LENGTH = 128_000;

export function recordProviderDirectedMessage(
  store: SessionStore,
  publisher: SessionPublisher,
  { providerSessionId, update, replayed }: ProviderDirectedMessage,
  now: () => string
): void {
  const id = `provider-session-message:${JSON.stringify([providerSessionId, update.messageId])}`;
  const existing = currentMessage(store, id);
  if (update.sessionUpdate === 'session_message' && update.content === undefined) {
    return;
  }
  const previous =
    existing && (!replayed || replayed.has(existing)) ? (existing.message?.text ?? '') : '';
  const text =
    update.sessionUpdate === 'session_message'
      ? (update.content?.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('') ??
        '')
      : update.content.type === 'text'
        ? previous + update.content.text
        : undefined;
  if (text === undefined) {
    return;
  }
  if (!text) {
    if (existing && removeTranscriptMessageById(store, id)) {
      publisher.forwardSnapshot(store, {
        reason: 'remove_transcript_message',
        removedMessageIds: [id],
      });
    }
    return;
  }
  const row = publishProviderMessage(
    store,
    publisher,
    id,
    {
      type: 'system',
      subtype: 'session_message',
      text: text.slice(0, MAX_DIRECTED_MESSAGE_LENGTH),
    },
    now,
    existing
  );
  replayed?.add(row);
}
