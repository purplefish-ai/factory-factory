import { createLogger } from '@/backend/services/logger.service';
import type {
  SessionCommandHandler,
  SessionCommandOutcome,
  SessionExecutionCommandServices,
} from '@/backend/services/session/service/chat/session-command.types';
import { DEBUG_CHAT_WS } from '@/backend/services/session/service/logging/chat-websocket-debug';
import { MessageState, type QueuedMessage } from '@/shared/acp-protocol';
import type { RemoveQueuedMessageInput } from '@/shared/websocket';

const logger = createLogger('chat-message-handlers');

export function createRemoveQueuedMessageHandler(deps: {
  cancelHuman?: (sessionId: string, messageId: string) => Promise<string>;
  domain: Pick<
    SessionExecutionCommandServices['domain'],
    'removeQueuedMessage' | 'emitDelta' | 'waitForMessageAdmission'
  >;
}): SessionCommandHandler<RemoveQueuedMessageInput> {
  return ({ sessionId }, message) => {
    const { messageId } = message;
    if (messageId.startsWith('pr-event-')) {
      return { replies: [{ type: 'error', error: { kind: 'background_monitoring_required' } }] };
    }
    if (deps.cancelHuman) {
      return deps.cancelHuman(sessionId, messageId).then((result): SessionCommandOutcome => {
        if (result !== 'cancelled') {
          return {
            replies: [
              {
                type: 'error',
                error: {
                  kind: 'queue_input_invalid',
                  reason:
                    result === 'already_started'
                      ? 'Delivery may already be underway.'
                      : 'Message changed. Refresh the queue.',
                },
              },
            ],
          };
        }
        deps.domain.emitDelta(sessionId, {
          type: 'message_state_changed',
          id: messageId,
          newState: MessageState.CANCELLED,
        });
        return { replies: [] };
      });
    }
    const cancel = (expectedMessage?: QueuedMessage): SessionCommandOutcome => {
      const removed = expectedMessage
        ? deps.domain.removeQueuedMessage(sessionId, messageId, { expectedMessage })
        : deps.domain.removeQueuedMessage(sessionId, messageId);

      if (removed) {
        deps.domain.emitDelta(sessionId, {
          type: 'message_state_changed',
          id: messageId,
          newState: MessageState.CANCELLED,
        });
        if (DEBUG_CHAT_WS) {
          logger.info('[Chat WS] Queued message cancelled', { sessionId, messageId });
        }
      } else {
        return { replies: [{ type: 'error', error: { kind: 'message_not_queued' } }] };
      }
      return { replies: [] };
    };
    const admission = deps.domain.waitForMessageAdmission(sessionId, messageId);
    return admission ? admission.settled.then(() => cancel(admission.message)) : cancel();
  };
}
