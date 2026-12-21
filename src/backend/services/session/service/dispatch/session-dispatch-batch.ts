import { createLogger } from '@/backend/services/logger.service';
import {
  recordPreparationFailure,
  deferDelivery,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { PermanentAttachmentError } from '@/backend/services/session/service/attachments/attachment-processing';
import type { SessionCallerGuard } from '@/backend/services/session/service/bridges';
import { createPRDeliveryBlockedError } from '@/backend/services/session/service/delivery/pr-delivery-failure';
import type { NotificationDispatchClaim } from '@/backend/services/session/service/delivery/session-notification-delivery.service';
import { PromptGateError } from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import { sessionErrorMetadata } from '@/backend/services/session/service/logging/session-log-metadata';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import {
  MessageState,
  resolveSelectedModel,
  type AgentContentItem,
  type QueuedMessage,
} from '@/shared/acp-protocol';
import { refreshPrompts } from './human-attempt';
import type {
  SessionDispatchDependencies,
  SessionDispatchNotificationDeliveryService,
} from './session-dispatch.types';
import { isKnownUnsentDispatchFailure } from './session-mail-signal-dispatch';

const logger = createLogger('session-dispatch-batch');

/** Retain interrupted human prompts unless rejection proves they were never sent. */
export function rollbackStoppedDispatchMessage(
  sessionId: string,
  message: QueuedMessage,
  notifications: Pick<SessionDispatchNotificationDeliveryService, 'isNotificationMessage'> | null,
  error: unknown
): void {
  if (
    message.source ||
    notifications?.isNotificationMessage(message.id) ||
    isKnownUnsentDispatchFailure(error) ||
    error instanceof PermanentAttachmentError
  ) {
    sessionDomainService.removeTranscriptMessageById(sessionId, message.id, {
      emitSnapshot: false,
      preservePRUpdateOutcome: true,
    });
  }
}

/** Slash commands must remain standalone so providers interpret them as commands. */
function isCommand(message: QueuedMessage): boolean {
  return !message.source && message.text.trimStart().startsWith('/');
}

export async function prepareBatchContents(
  sessionId: string,
  messages: QueuedMessage[],
  buildContent: (message: QueuedMessage) => string | AgentContentItem[],
  reject: (message: QueuedMessage, error: PermanentAttachmentError) => void
) {
  const contents = new Map<QueuedMessage, string | AgentContentItem[]>();
  for (const message of [...messages]) {
    try {
      contents.set(message, buildContent(message));
    } catch (error) {
      if (!(error instanceof PermanentAttachmentError)) {
        throw error;
      }
      if (message.durable) {
        const rejected = await recordPreparationFailure(
          { sessionId, messageId: message.id },
          message.durable.revision,
          null
        );
        await refreshPrompts(sessionId);
        if (rejected) {
          sessionDomainService.emitDelta(sessionId, {
            type: 'message_state_changed',
            id: message.id,
            newState: MessageState.REJECTED,
            errorMessage: 'An attachment is invalid. Replace the attachment and send again.',
          });
        }
      } else {
        reject(message, error);
      }
      messages.splice(messages.indexOf(message), 1);
    }
  }
  return contents;
}

export function combineBatchContents(
  messages: QueuedMessage[],
  contents: Map<QueuedMessage, string | AgentContentItem[]>
): string | AgentContentItem[] {
  const parts = messages.map((message) => {
    const content = contents.get(message);
    if (content === undefined) {
      throw new Error('Queued message content was not prepared');
    }
    return content;
  });
  return parts.every((part) => typeof part === 'string')
    ? parts.join('\n\n')
    : parts.flatMap((part, index) => batchPartBlocks(part, index > 0));
}

function batchPartBlocks(part: string | AgentContentItem[], boundary: boolean): AgentContentItem[] {
  if (typeof part === 'string') {
    return [{ type: 'text', text: `${boundary ? '\n\n' : ''}${part}` }];
  }
  const firstText = part.findIndex((block) => block.type === 'text');
  // Claude restores each text block separately, so separators must stay with meaningful text.
  return part.map((block, index) =>
    boundary && index === firstText && block.type === 'text'
      ? { ...block, text: `\n\n${block.text}` }
      : block
  );
}

async function releasePreparedBackgrounds(
  messages: QueuedMessage[],
  background: SessionDispatchDependencies['backgroundDelivery'],
  error: unknown,
  state: 'failed' | 'cancelled' = 'failed'
) {
  for (const message of messages.filter((item) => item.source)) {
    await background
      .fail(message, error, state)
      .catch((failure) =>
        logger.warn('PR claim recovery deferred', { messageId: message.id, error: failure })
      );
  }
}

function takeDispatchBatch(sessionId: string, messages: QueuedMessage[]): boolean {
  if (messages.length > 1) {
    return sessionDomainService.takeQueuedPrefix(sessionId, messages);
  }
  if (sessionDomainService.peekNextMessage(sessionId) !== messages[0]) {
    return false;
  }
  const message = sessionDomainService.dequeueNext(sessionId, { publish: false });
  if (!message) {
    return false;
  }
  messages[0] = message;
  return true;
}

export async function dispatchCollectedBatch(input: {
  sessionId: string;
  batch: Awaited<ReturnType<typeof collectDispatchBatch>>;
  backgroundDelivery: SessionDispatchDependencies['backgroundDelivery'];
  isCurrent(): boolean;
  send(messages: QueuedMessage[]): Promise<void>;
  onError(message: QueuedMessage, error: unknown): void;
  onSuccess(): void;
  scheduleRetry?(delay: number): void;
}): Promise<'retry' | undefined> {
  const { messages } = input.batch;
  try {
    if (!input.isCurrent()) {
      await releasePreparedBackgrounds(
        messages,
        input.backgroundDelivery,
        new Error('Session stopped before dispatch'),
        'cancelled'
      );
      return;
    }
    // Keep durable messages cancellable until the provider observer claims the
    // exact revisions. Only legacy batches reserve their queue slots here.
    if (messages.some((message) => message.durable)) {
      if (input.batch.status === 'retry') {
        await releasePreparedBackgrounds(
          messages,
          input.backgroundDelivery,
          createPRDeliveryBlockedError('preempted')
        );
        return 'retry';
      }
      try {
        await input.send(messages);
        input.onSuccess();
      } catch (error) {
        const stopped = !input.isCurrent();
        // The durable reconciler retries an unchanged eligible head on its next
        // scan. Legacy onError would requeue even an uncertain provider call.
        logger[stopped ? 'debug' : 'warn']('Durable dispatch interrupted', {
          ...(error instanceof PromptGateError && { gateReason: error.reason }),
          sessionId: input.sessionId,
          stopped,
          ...sessionErrorMetadata(error),
        });
        await releasePreparedBackgrounds(
          messages,
          input.backgroundDelivery,
          error,
          stopped ? 'cancelled' : 'failed'
        );
        const first = messages.find((message) => message.durable);
        if (!stopped && first && error instanceof PromptGateError) {
          // A gate can fail before the claim or after it. In the latter case, only
          // the revision released by this attempt is eligible, even if an edit races us.
          const released = error.released?.find((row) => row.messageId === first.id);
          const retry =
            released && first.durable && released.generation === first.durable.generation
              ? { ...first, durable: { ...first.durable, revision: released.revision } }
              : first;
          const failure = await deferDelivery(input.sessionId, retry, 'delivery');
          if (failure?.delay) {
            input.scheduleRetry?.(failure.delay);
          }
        }
        await refreshPrompts(input.sessionId);
        const queue = sessionDomainService.getQueueSnapshot(input.sessionId);
        if (input.isCurrent() && queue.length && messages.some((m, i) => m.id !== queue[i]?.id)) {
          return 'retry';
        }
      }
      return;
    }
    // Every selected message remains visible until the complete batch is ready.
    if (input.batch.status === 'retry' || !takeDispatchBatch(input.sessionId, messages)) {
      await releasePreparedBackgrounds(
        messages,
        input.backgroundDelivery,
        createPRDeliveryBlockedError('preempted')
      );
      return 'retry';
    }
    const release = sessionDomainService.trackDispatchBatch(input.sessionId, messages);
    try {
      await input.send(messages);
      input.onSuccess();
    } catch (error) {
      // Requeue from the end so a busy provider preserves FIFO order.
      const backwards = [...messages].reverse();
      await releasePreparedBackgrounds(
        backwards,
        input.backgroundDelivery,
        error,
        input.isCurrent() ? 'failed' : 'cancelled'
      );
      for (const message of backwards) {
        input.onError(message, error);
      }
    } finally {
      release();
    }
  } finally {
    input.batch.release();
  }
  return undefined;
}

async function dropDuplicateNotification(
  notifications: SessionDispatchNotificationDeliveryService,
  sessionId: string,
  messageId: string,
  claims: Extract<NotificationDispatchClaim, { status: 'claimed' }>[],
  guard?: SessionCallerGuard
) {
  if (guard) {
    await guard.check();
    guard.assertCurrent?.();
  }
  const claim = notifications.claimForDispatch(sessionId, messageId);
  if (claim.status === 'claimed') {
    claims.push(claim);
  }
  const duplicate =
    claim.status === 'duplicate' ||
    (claim.status === 'claimed' && (await notifications.isAlreadyDelivered(claim.notificationId)));
  if (duplicate) {
    if (guard) {
      await guard.check();
      guard.assertCurrent?.();
    }
    notifications.removeDuplicateFromQueue(sessionId, messageId);
  }
  return duplicate;
}

/** Receipt/notification acknowledgement must never roll back a successful provider turn. */
export async function acknowledgeSentBatch(input: {
  sessionId: string;
  messages: QueuedMessage[];
  backgroundDelivery: SessionDispatchDependencies['backgroundDelivery'];
  notifications: SessionDispatchNotificationDeliveryService;
  isCurrent(): boolean;
}) {
  for (const message of input.messages) {
    try {
      if (message.source) {
        await input.backgroundDelivery.complete(message);
      } else if (!message.id.startsWith('workspace-mail-wake-')) {
        await input.notifications.acknowledgeSuccessfulDispatch(message.id);
      }
    } catch (error) {
      logger.warn('Queued message received; delivery acknowledgement deferred', {
        sessionId: input.sessionId,
        messageId: message.id,
        error,
      });
    }
  }
  const background = input.messages.find((message) => message.source);
  if (background?.source && input.isCurrent()) {
    await input.notifications
      .recoverPending({
        sessionId: input.sessionId,
        workspaceId: background.source.request.workspaceId,
        assertAllowed: () => {
          if (!input.isCurrent()) {
            throw new Error('Session stopped before notification recovery');
          }
        },
      })
      .catch((error) =>
        logger.warn('Notification recovery deferred after successful turn', {
          sessionId: input.sessionId,
          error,
        })
      );
  }
}

/** Freeze one next-turn batch while retaining notification claims until its send settles. */
export async function collectDispatchBatch(input: {
  sessionId: string;
  first: QueuedMessage;
  notifications: SessionDispatchNotificationDeliveryService;
  prepareBackground(message: QueuedMessage): Promise<boolean>;
  guard?: SessionCallerGuard;
  isCurrent(): boolean;
}) {
  const messages = [input.first];
  const claims: Extract<NotificationDispatchClaim, { status: 'claimed' }>[] = [];
  const release = () => claims.forEach((claim) => claim.release());
  const snapshot = sessionDomainService.getQueueSnapshot(input.sessionId);
  if (snapshot[0] !== input.first) {
    return { status: 'retry' as const, messages, release };
  }
  if (isCommand(input.first)) {
    return { status: 'ready' as const, messages, release };
  }
  try {
    for (const message of snapshot.slice(1)) {
      if (
        !input.isCurrent() ||
        // Legacy notification envelopes have no transactional source owner.
        (message.durable && messages.some((m) => m.id.startsWith('workspace-notification-'))) ||
        (message.id.startsWith('workspace-notification-') && messages.some((m) => m.durable)) ||
        (message.durable?.groupId ?? null) !== (input.first.durable?.groupId ?? null) ||
        isCommand(message) ||
        input.notifications.isMailSignalQuarantined(message.id)
      ) {
        break;
      }
      // One PR claim already covers all pending facts for this conversation.
      if (message.source && messages.some((item) => item.source)) {
        break;
      }
      if (
        await dropDuplicateNotification(
          input.notifications,
          input.sessionId,
          message.id,
          claims,
          input.guard
        )
      ) {
        continue;
      }
      if (message.source && !(await input.prepareBackground(message))) {
        break;
      }
      messages.push(message);
    }
    return { status: 'ready' as const, messages, release };
  } catch (error) {
    release();
    throw error;
  }
}

export async function prepareBackgroundForDispatch(
  dependencies: Pick<SessionDispatchDependencies, 'runtimeManager' | 'backgroundDelivery'>,
  dbSessionId: string,
  peeked: QueuedMessage,
  isCurrent: () => boolean,
  guard?: SessionCallerGuard
): Promise<boolean> {
  if (!peeked.source) {
    return true;
  }
  if (
    dependencies.runtimeManager.isSessionPromptInFlight(dbSessionId) ||
    sessionDomainService.getPendingInteractiveRequest(dbSessionId)
  ) {
    return false;
  }
  const prepared = await dependencies.backgroundDelivery.prepare(
    dbSessionId,
    peeked,
    ...(guard ? [guard] : [])
  );
  try {
    if (guard) {
      await guard.check();
      guard.assertCurrent?.();
    }
  } catch (error) {
    if (prepared.status === 'ready') {
      await prepared.releaseOnRejection(error);
    }
    throw error;
  }
  if (prepared.status === 'discard') {
    sessionDomainService.removeQueuedMessage(dbSessionId, peeked.id, {
      expectedMessage: peeked,
    });
    return false;
  }
  if (prepared.status !== 'ready') {
    return false;
  }
  if (!isCurrent()) {
    await dependencies.backgroundDelivery.fail(
      peeked,
      new Error('Session stopped before dispatch'),
      'cancelled'
    );
    return false;
  }

  return true;
}

export function publishDispatch(
  dbSessionId: string,
  messages: QueuedMessage[],
  msg: QueuedMessage
) {
  return messages.map((message) => {
    if (!message.source) {
      message.settings = { ...msg.settings };
    }
    const order = sessionDomainService.allocateOrder(dbSessionId);
    const userMessage = {
      text: message.text,
      timestamp: message.timestamp,
      attachments: message.attachments,
      settings: {
        ...msg.settings,
        selectedModel: resolveSelectedModel(msg.settings.selectedModel),
      },
      order,
    };
    sessionDomainService.commitSentUserMessageAtOrder(dbSessionId, message, order);
    sessionDomainService.emitDelta(dbSessionId, {
      type: 'message_state_changed',
      id: message.id,
      newState: MessageState.DISPATCHED,
      userMessage,
    });
    return { message, userMessage };
  });
}
