import { crashAt } from '@/backend/services/crash-point';
import { createLogger } from '@/backend/services/logger.service';
import { validateAttachment } from '@/backend/services/session/service/attachments/attachment-processing';
import {
  buildAcceptedMessageStateChange,
  buildQueuedMessage,
} from '@/backend/services/session/service/chat/chat-message-handlers/utils';
import type {
  SessionCommandHandler,
  SessionExecutionCommandServices,
} from '@/backend/services/session/service/chat/session-command.types';
import { MessageState } from '@/shared/acp-protocol';
import { PR_EVENT_MESSAGE_ID_PREFIX } from '@/shared/pr-monitoring';
import type { QueueMessageInput } from '@/shared/websocket';
import { isWorkspaceNotificationId } from '@/shared/workspace-notifications';

const logger = createLogger('chat-message-handlers');

function validateAttachments(attachments: QueueMessageInput['attachments']): string | null {
  if (!attachments?.length) {
    return null;
  }

  try {
    for (const attachment of attachments) {
      validateAttachment(attachment);
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid attachment';
  }
}

function isReservedId(id: string): boolean {
  return (
    id.startsWith('initial-') ||
    id.startsWith(PR_EVENT_MESSAGE_ID_PREFIX) ||
    isWorkspaceNotificationId(id)
  );
}

// Database exceptions may contain submitted text. Log only recognized diagnostic codes.
function resumeFailure(error: unknown) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (
    typeof code === 'string' &&
    /^(P[0-9]{4}|SQLITE_BUSY|SQLITE_LOCKED|ETIMEDOUT|ECONNRESET)$/.test(code)
  ) {
    return code;
  }
  return error instanceof TypeError ? 'TypeError' : 'unknown';
}

function validateQueueMessageInput(
  message: QueueMessageInput,
  text: string | undefined
): string | null {
  const hasContent = text || (message.attachments && message.attachments.length > 0);
  if (!hasContent) {
    return 'Empty message';
  }

  if (!message.id) {
    return 'Missing message id';
  }

  if (
    message.source !== undefined ||
    isReservedId(message.id) ||
    (message.replaces && isReservedId(message.replaces))
  ) {
    return 'Reserved message id';
  }

  return validateAttachments(message.attachments);
}

export function createQueueMessageHandler(
  deps: Pick<SessionExecutionCommandServices, 'backgroundDelivery' | 'submitHuman'> & {
    domain: Pick<SessionExecutionCommandServices['domain'], 'emitDelta'>;
    tryDispatchNextMessage: (sessionId: string) => Promise<void>;
  }
): SessionCommandHandler<QueueMessageInput> {
  return async ({ sessionId }, message) => {
    const text = message.text?.trim();
    const messageId = message.id;
    const invalid = validateQueueMessageInput(message, text);
    if (invalid || !message.generation || message.capability !== 'durable-human-prompts-v1') {
      const reason = invalid ?? 'Refresh this page to use durable messages.';
      if (!messageId) {
        return { replies: [{ type: 'error', error: { kind: 'queue_input_invalid', reason } }] };
      }
      return {
        replies: [
          {
            type: 'message_state_changed',
            id: messageId,
            newState: MessageState.REJECTED,
            errorMessage: reason,
          },
        ],
      };
    }
    const isCurrent = deps.backgroundDelivery.captureResumeGuard(sessionId);
    const result = await deps.submitHuman({
      sessionId,
      generation: message.generation,
      replaces: message.replaces,
      message: buildQueuedMessage(messageId, message, text ?? ''),
    });
    if (!result.current) {
      const reason = {
        conflict: 'This message ID has already been used.',
        full: 'The message queue is full.',
        stale: 'The session has changed. Review this message before sending again.',
      }[result.result];
      return { replies: [{ type: 'error', error: { kind: 'queue_input_invalid', reason } }] };
    }
    // A retry can arrive after dispatch. Acknowledge the durable ID without
    // projecting the message back into the live queue.
    const accepted =
      result.position >= 0
        ? buildAcceptedMessageStateChange(messageId, result.current.message, result.position)
        : {
            type: 'message_state_changed' as const,
            id: messageId,
            newState: MessageState.ACCEPTED,
          };
    if (result.result === 'duplicate') {
      return { replies: [{ type: 'session_delta', data: accepted }] };
    }
    deps.domain.emitDelta(sessionId, accepted);
    crashAt('after-message-queued');
    void deps.backgroundDelivery
      .userResume(sessionId, isCurrent)
      .catch((error: unknown) =>
        logger.warn('Background resume deferred', { sessionId, cause: resumeFailure(error) })
      );
    await deps.tryDispatchNextMessage(sessionId);
    return { replies: [] };
  };
}
