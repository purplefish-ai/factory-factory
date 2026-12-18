import { createHash, randomUUID } from 'node:crypto';
import { crashAt } from '@/backend/services/crash-point';
import { createLogger } from '@/backend/services/logger.service';
import {
  arm,
  observe,
  promptTransaction,
  unsettledAttempts,
  reviewPromptBindings,
  type PreparedCall,
  type CallMember,
  type SourceOwner,
} from '@/backend/services/session/resources/human-prompt.accessor';
import type { AcpPromptObservation } from '@/backend/services/session/service/acp/acp-prompt-controller';
import type { AcpPromptGuard } from '@/backend/services/session/service/acp/acp-runtime-manager';
import { toAcpSessionId } from '@/backend/services/session/service/acp/acp-session-identity';
import type { SessionCallerGuard } from '@/backend/services/session/service/bridges';
import {
  PromptGateError,
  SessionPromptNotSentError,
} from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import {
  activePromptAttempts as active,
  isPromptAttemptActive,
} from '@/backend/services/session/service/store/human-attempt-activity';
import { assertPromptAuthority } from '@/backend/services/session/service/store/human-prompt-decisions';
import { projectQueue } from '@/backend/services/session/service/store/human-submission.service';
import { sessionDomainService as domain } from '@/backend/services/session/service/store/session-domain.service';
import type { QueuedMessage } from '@/shared/acp-protocol';
import type { Prisma } from '@prisma-gen/client';
import type {
  SessionDispatchDependencies,
  SessionDispatchNotificationDeliveryService,
} from './session-dispatch.types';

const logger = createLogger('human-attempt');

export async function hasHumanHold(tx: Prisma.TransactionClient, sessionId: string) {
  const authority = await tx.promptAuthority.findUnique({
    where: { sessionId },
    select: {
      hold: true,
      submissions: {
        where: { disposition: 'queued' },
        orderBy: [{ position: 'asc' }, { sequence: 'asc' }],
        take: 1,
        select: { retryAt: true },
      },
    },
  });
  const retryAt = authority?.submissions[0]?.retryAt;
  if (authority?.hold || (retryAt && retryAt.getTime() > Date.now())) {
    return true;
  }
  if (!(await reviewPromptBindings(tx, sessionId))) {
    return true;
  }
  return (await unsettledAttempts(tx, sessionId)).some((attempt) => !active.has(attempt.id));
}

export async function refreshPrompts(sessionId: string) {
  try {
    await projectQueue(sessionId, domain);
  } catch {
    logger.warn('Queue refresh deferred', { sessionId });
  }
}

function createObservation(call: PreparedCall, assertCurrent: () => void): AcpPromptObservation {
  const { sessionId, source } = call;
  const attemptId = randomUUID();
  let armed = false;
  const settle = async (
    kind:
      | 'COMPLETED'
      | 'CANCELLED'
      | 'FAILED'
      | 'unsent'
      | 'unknown'
      | 'injected'
      | 'promptRequired',
    cause?: unknown
  ) => {
    try {
      if (kind !== 'unknown') {
        crashAt('before-human-attempt-settlement');
      }
      const released = await observe(attemptId, {
        sessionId,
        source,
        kind,
        retryAt: new Date(Date.now() + 1000),
      });
      if (cause instanceof PromptGateError) {
        cause.released = released;
      }
      const outcome =
        kind === 'unknown'
          ? 'unknown'
          : kind === 'unsent' || kind === 'promptRequired'
            ? 'unsent'
            : 'received';
      for (const owner of call.owners ?? []) {
        try {
          await owner.applyDisposition?.(attemptId, outcome);
        } catch {
          logger.warn('Source acknowledgement deferred', { sessionId, attemptId });
        }
      }
    } finally {
      active.delete(attemptId);
      await refreshPrompts(sessionId);
    }
  };
  return {
    get attemptId() {
      return armed ? attemptId : undefined;
    },
    assertCurrent,
    beforeSend: async () => {
      // Register before committing so that even a simultaneous read sees a live owner.
      active.add(attemptId);
      try {
        const claimed = await promptTransaction((tx) =>
          arm(tx, { ...call, attemptId }, isPromptAttemptActive)
        );
        if (!claimed) {
          throw new SessionPromptNotSentError('Prompt selection or authority changed');
        }
      } catch (error) {
        active.delete(attemptId);
        if (error instanceof SessionPromptNotSentError) {
          throw error;
        }
        throw new SessionPromptNotSentError('Prompt claim failed before dispatch', {
          cause: error,
        });
      }
      armed = true;
      crashAt('after-human-attempt-armed');
    },
    steeringOutcome: settle,
    ambiguous: () => settle('unknown'),
    unsent: (cause) => settle('unsent', cause),
    outcome: ({ result }) => settle(result),
  };
}

export function humanDispatchGuard(input: {
  mode?: PreparedCall['mode'];
  background?: SessionDispatchDependencies['backgroundDelivery'];
  notifications?: SessionDispatchNotificationDeliveryService;
  sessionId: string;
  messages: QueuedMessage[];
  settings: QueuedMessage['settings'];
  guard?: SessionCallerGuard;
  isCurrent(): boolean;
  onClaim?(): void;
}): AcpPromptGuard {
  const { sessionId, messages, guard, settings } = input;
  const generation = messages.find((m) => m.durable)?.durable?.generation;
  if (!generation) {
    throw new SessionPromptNotSentError('Missing prompt generation');
  }
  const owners: SourceOwner[] = [];
  const members: CallMember[] = messages.map((m) => {
    if (!m.durable) {
      const owner = m.source
        ? input.background?.captureSource?.(m)
        : input.notifications?.captureMailSignalReceipt(sessionId, m.id, m)?.source;
      if (!owner) {
        throw new SessionPromptNotSentError('Unbound delivery claim');
      }
      owners.push(owner);
      return owner.member;
    }
    if (m.durable?.generation !== generation) {
      throw new SessionPromptNotSentError('Unbound batch member');
    }
    return { kind: 'human', id: m.id, revision: m.durable.revision };
  });
  const assertCurrent = () => {
    guard?.assertCurrent?.();
    assertPromptAuthority(sessionId, generation);
    if (!input.isCurrent()) {
      throw new SessionPromptNotSentError('Session stopped before dispatch');
    }
  };
  return {
    check: async () => {
      await guard?.check();
      assertCurrent();
    },
    assertCurrent,
    onBeforePromptSend: () => {
      input.onClaim?.();
      guard?.onBeforePromptSend?.();
      assertCurrent();
    },
    observePrompt: (prompt, lifecycleGeneration) => ({
      lifecycleGeneration,
      createObservation: (source, assertRuntime) =>
        createObservation(
          {
            sessionId,
            conversationId: toAcpSessionId,
            source,
            members,
            owners,
            generation,
            settings,
            mode: input.mode ?? 'turn',
            digest: createHash('sha256').update(JSON.stringify(prompt)).digest('hex'),
          },
          () => {
            assertCurrent();
            assertRuntime();
          }
        ),
    }),
  };
}
