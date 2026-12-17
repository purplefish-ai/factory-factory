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

function isReservedSubmission(message: QueueMessageInput): boolean {
  return (
    message.source !== undefined ||
    message.id?.startsWith(PR_EVENT_MESSAGE_ID_PREFIX) ||
    isWorkspaceNotificationId(message.id)
  );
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

  if (isReservedSubmission(message)) {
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
    const queuedMsg = buildQueuedMessage(messageId, message, text ?? '');
    const frame = message;
    const invalid = validateQueueMessageInput(message, text);
    if (
      invalid ||
      !frame.generation ||
      frame.capability !== 'durable-human-prompts-v1' ||
      messageId.startsWith('initial-') ||
      frame.replaces?.startsWith('initial-')
    ) {
      return {
        replies: [
          {
            type: 'error',
            error: {
              kind: 'queue_input_invalid',
              reason: invalid ?? 'Refresh this page to use durable messages.',
            },
          },
        ],
      };
    }
    const isCurrent = deps.backgroundDelivery.captureResumeGuard(sessionId);
    const result = await deps.submitHuman({
      sessionId,
      generation: frame.generation,
      replaces: frame.replaces,
      message: queuedMsg,
    });
    if (!result.current) {
      const reason = {
        conflict: 'This message ID has already been used.',
        full: 'The message queue is full.',
        stale: 'The session has changed. Review this message before sending again.',
      }[result.result];
      return { replies: [{ type: 'error', error: { kind: 'queue_input_invalid', reason } }] };
    }
    if (result.position >= 0) {
      const accepted = buildAcceptedMessageStateChange(
        messageId,
        result.current.message,
        result.position
      );
      if (result.result === 'duplicate') {
        return { replies: [{ type: 'session_delta', data: accepted }] };
      }
      deps.domain.emitDelta(sessionId, accepted);
    }
    if (result.result === 'inserted') {
      crashAt('after-message-queued');
      void deps.backgroundDelivery
        .userResume(sessionId, isCurrent)
        .catch(() => logger.warn('Background resume deferred', { sessionId }));
      await deps.tryDispatchNextMessage(sessionId);
    }
    return { replies: [] };
  };
}
