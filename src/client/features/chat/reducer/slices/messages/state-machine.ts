import {
  applyRendererMessages,
  debugLog,
  insertMessageByOrder,
} from '@/client/features/chat/reducer/helpers';
import type {
  ChatAction,
  ChatState,
  RecoverableQueuedMessage,
} from '@/client/features/chat/reducer/types';
import type { ChatMessage } from '@/lib/chat-protocol';
import { MessageState, queuedMessagePlaceholder } from '@/lib/chat-protocol';
import { retainPRUpdateOutcome } from './pr-update-delivery';
import { withoutMessageIds } from './queue';

type StateChange = Extract<ChatAction, { type: 'MESSAGE_STATE_CHANGED' }>['payload'];
type StateChangeUserMessage = NonNullable<StateChange['userMessage']>;

export function reduceMessageStateMachineSlice(state: ChatState, action: ChatAction): ChatState {
  if (action.type !== 'MESSAGE_STATE_CHANGED') {
    return state;
  }
  const { id, newState, userMessage, errorMessage, queuePosition } = action.payload;

  switch (newState) {
    case MessageState.ACCEPTED:
      return userMessage
        ? handleAcceptedState(state, id, userMessage, queuePosition)
        : {
            ...state,
            latestThinking: null,
            pendingMessages: withoutMessageIds(state.pendingMessages, [id]),
          };
    case MessageState.DISPATCHED:
    case MessageState.COMMITTED:
      return upsertUserMessageFromStateChange(removeFromQueue(state, id), id, userMessage);
    case MessageState.COMPLETE:
      return removeFromQueue(state, id);
    case MessageState.CANCELLED:
      return (
        retainPRUpdateOutcome(state, id, 'cancelled', errorMessage, userMessage) ??
        discardMessage(state, id)
      );
    case MessageState.REJECTED:
    case MessageState.FAILED:
      return (
        retainPRUpdateOutcome(state, id, 'failed', errorMessage, userMessage) ??
        handleRejectedOrFailedState(state, id, errorMessage, userMessage)
      );
    default:
      debugLog(`[chat-reducer] Ignoring state transition to ${newState} for message ${id}`);
      return state;
  }
}

function handleAcceptedState(
  state: ChatState,
  id: string,
  userMessage: StateChangeUserMessage,
  queuePosition?: number
): ChatState {
  const queued: RecoverableQueuedMessage = {
    id,
    text: userMessage.text,
    timestamp: userMessage.timestamp,
    attachments: userMessage.attachments,
    sessionId: state.pendingMessages.get(id)?.sessionId ?? state.queuedMessages.get(id)?.sessionId,
    settings: userMessage.settings ?? {
      selectedModel: null,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled: false,
    },
  };
  const next = {
    ...state,
    queuedMessages: new Map(state.queuedMessages).set(id, queued),
    pendingMessages: withoutMessageIds(state.pendingMessages, [id]),
    latestThinking: null,
  };
  if (state.messages.some((message) => message.id === id)) {
    return next;
  }

  const message = queuedMessagePlaceholder(queued, queuePosition);
  // Replay also uses ACCEPTED for committed history, which already has an order.
  if (userMessage.order !== undefined) {
    message.order = userMessage.order;
  }
  return applyRendererMessages(next, insertMessageByOrder(state.messages, message));
}

function upsertUserMessageFromStateChange(
  state: ChatState,
  id: string,
  userMessage?: StateChangeUserMessage
): ChatState {
  if (userMessage?.order === undefined) {
    return state;
  }

  // A reconnect may have missed ACCEPTED. Rebuild the row or move it to its assigned order.
  const index = state.messages.findIndex((message) => message.id === id);
  const updated: ChatMessage = {
    ...(state.messages[index] ?? { id, source: 'user' }),
    text: userMessage.text,
    timestamp: userMessage.timestamp,
    attachments: userMessage.attachments,
    order: userMessage.order,
  };
  const remaining = index < 0 ? state.messages : state.messages.filter((_, i) => i !== index);
  return applyRendererMessages(state, insertMessageByOrder(remaining, updated));
}

function removeFromQueue(state: ChatState, id: string): ChatState {
  return { ...state, queuedMessages: withoutMessageIds(state.queuedMessages, [id]) };
}

function discardMessage(state: ChatState, id: string): ChatState {
  return applyRendererMessages(
    removeFromQueue(state, id),
    state.messages.filter((m) => m.id !== id)
  );
}

function handleRejectedOrFailedState(
  state: ChatState,
  id: string,
  errorMessage?: string,
  userMessage?: StateChangeUserMessage
): ChatState {
  const queuedMessage = state.queuedMessages.get(id);
  const pendingContent = state.pendingMessages.get(id);
  const recoveryContent = queuedMessage ?? pendingContent ?? userMessage;

  return discardMessage(
    {
      ...state,
      pendingMessages: withoutMessageIds(state.pendingMessages, [id]),
      lastRejectedMessage: recoveryContent
        ? {
            text: recoveryContent.text,
            attachments: recoveryContent.attachments,
            error: errorMessage ?? 'Message failed',
            sessionId:
              queuedMessage?.sessionId ?? pendingContent?.sessionId ?? userMessage?.sessionId,
          }
        : state.lastRejectedMessage,
    },
    id
  );
}
