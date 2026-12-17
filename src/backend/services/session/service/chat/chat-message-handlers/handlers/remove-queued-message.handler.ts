import type {
  SessionCommandHandler,
  SessionExecutionCommandServices,
} from '@/backend/services/session/service/chat/session-command.types';
import { MessageState } from '@/shared/acp-protocol';
import type { RemoveQueuedMessageInput } from '@/shared/websocket';

export function createRemoveQueuedMessageHandler(
  deps: Pick<SessionExecutionCommandServices, 'cancelHuman'> & {
    domain: Pick<SessionExecutionCommandServices['domain'], 'emitDelta'>;
  }
): SessionCommandHandler<RemoveQueuedMessageInput> {
  return async ({ sessionId }, { messageId }) => {
    if (messageId.startsWith('pr-event-')) {
      return { replies: [{ type: 'error', error: { kind: 'background_monitoring_required' } }] };
    }
    const result = await deps.cancelHuman(sessionId, messageId);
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
  };
}
