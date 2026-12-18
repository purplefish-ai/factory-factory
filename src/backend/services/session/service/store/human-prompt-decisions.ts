import { promptStorageScope } from '@/backend/lib/prompt-storage-scope';
import {
  type Decision,
  promptTransaction,
  revoke,
  finishPromptStop,
  sessionAuthority,
  resolveAttempt,
  unresolvedAttempts,
  readSubmission,
  cancelPrompt,
  editQueuedPrompts,
  resumeAuthority,
  resumeDelivery,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { DeliveryFailureSchema } from '@/shared/acp-protocol/protocol/chat-server-message-schema';
import { isPromptAttemptActive } from './human-attempt-activity';
import { projectQueue } from './human-submission.service';
import { sessionDomainService as domain } from './session-domain.service';

const stopping = new Map<string, symbol>();
// null fences an uncommitted stop until a subsequent stop can persist it.
const epochs = new Map<string, string | null>();
export function assertPromptAuthority(sessionId: string, generation: string) {
  const epoch = epochs.get(sessionId);
  if (stopping.has(sessionId) || (epoch !== undefined && epoch !== generation)) {
    throw new Error('Session authorization changed');
  }
}

export async function stopPrompts(sessionId: string, reason: 'stop' | 'delete' | 'archive') {
  const token = Symbol();
  stopping.set(sessionId, token);
  const authority = await promptTransaction(async (tx) => {
    await revoke(tx, sessionId, reason);
    return tx.promptAuthority.findUnique({ where: { sessionId } });
  }).catch((error: unknown) => {
    if (stopping.get(sessionId) === token) {
      stopping.delete(sessionId);
      epochs.set(sessionId, null);
    }
    throw error;
  });
  if (authority && stopping.get(sessionId) === token) {
    epochs.set(sessionId, authority.generation);
  }
  return async (quiescent = true) => {
    try {
      if (quiescent && reason === 'stop' && authority) {
        await finishPromptStop(sessionId, authority.generation);
      }
    } finally {
      // A failed teardown leaves the durable hold for explicit recovery.
      if (stopping.get(sessionId) === token) {
        stopping.delete(sessionId);
      }
    }
  };
}

export async function persistQueuedSettings(...args: Parameters<typeof editQueuedPrompts>) {
  if (await editQueuedPrompts(...args)) {
    await projectQueue(args[0], domain);
  }
}

export async function cancelHuman(sessionId: string, messageId: string) {
  const id = { sessionId, messageId };
  const prior = await promptTransaction((tx) => readSubmission(tx, id));
  if (!prior) {
    return 'stale';
  }
  const revision =
    domain.getQueueSnapshot(sessionId).find((message) => message.id === messageId)?.durable
      ?.revision ?? prior.revision;
  const result = await cancelPrompt(id, revision);
  await projectQueue(sessionId, domain);
  return result;
}

interface Ports {
  acpRuntimeManager: {
    getBrowseClient(sessionId: string): { isPromptInFlight?: boolean } | undefined;
    stopAndQuiesce(sessionId: string): Promise<void>;
    ensureExclusiveRuntime(sessionId: string): Promise<'available' | 'busy' | 'unverified'>;
  };
  sessionDispatchService: { tryDispatchNextMessage(sessionId: string): Promise<void> };
}

export async function promptStatus({
  sessionId,
  messageIds,
}: {
  sessionId: string;
  messageIds: string[];
}) {
  return promptTransaction(async (tx) => {
    const { generation, revision, hold, deliveryFailure } = await sessionAuthority(tx, sessionId);
    const submissions = await tx.humanSubmission.findMany({
      where: {
        sessionId,
        OR: [{ messageId: { in: messageIds } }, { replaces: { in: messageIds } }],
      },
      select: { messageId: true, replaces: true, revision: true, disposition: true },
    });
    const pending = await unresolvedAttempts(tx, sessionId);
    const attempts = pending
      .filter((row) => !isPromptAttemptActive(row.id))
      .map((row) => ({
        id: row.id,
        revision: row.revision,
        messageIds: row.submissions.map((item) => item.messageId),
        text: row.submissions
          .map(({ submitted }) =>
            typeof submitted === 'object' &&
            submitted &&
            'text' in submitted &&
            typeof submitted.text === 'string'
              ? submitted.text
              : ''
          )
          .join('\n'),
        canResolve: !hold && row === pending[0],
      }));
    const storageScope = promptStorageScope();
    return {
      generation,
      storageScope,
      capability: 'durable-human-prompts-v1' as const,
      revision,
      hold: hold === 'stop' && !stopping.has(sessionId) ? 'interrupted-stop' : hold,
      failure: DeliveryFailureSchema.safeParse(deliveryFailure).data,
      submissions,
      attempts,
    };
  });
}

export async function decidePrompt(
  ports: Ports,
  input: Decision | { sessionId: string; generation: string; revision: number; startNew?: boolean }
) {
  const { sessionId } = input;
  const epoch = epochs.get(sessionId);
  if (
    epoch === null ||
    stopping.has(sessionId) ||
    ('id' in input && isPromptAttemptActive(input.id))
  ) {
    return 'blocked';
  }
  const runtime = ports.acpRuntimeManager;
  const handle = runtime.getBrowseClient(sessionId);
  if (handle) {
    // An idle adapter can outlive a timeout. Retire only the reviewed, idle
    // incarnation. Never interrupt an active turn to settle a steering request.
    const valid = await promptTransaction(async (tx) => {
      const current = await sessionAuthority(tx, sessionId);
      if (current.generation !== input.generation) {
        return false;
      }
      if (!('id' in input)) {
        return (
          current.revision === input.revision &&
          !!current.hold &&
          (!input.startNew || current.hold === 'missing')
        );
      }
      const first = (await unresolvedAttempts(tx, sessionId))[0];
      return !current.hold && first?.id === input.id && first.revision === input.revision;
    });
    if (!valid) {
      return 'stale';
    }
    if (
      stopping.has(sessionId) ||
      handle !== runtime.getBrowseClient(sessionId) ||
      handle.isPromptInFlight
    ) {
      return 'blocked';
    }
    await runtime.stopAndQuiesce(sessionId);
  }
  if ((await runtime.ensureExclusiveRuntime(sessionId)) !== 'available') {
    return 'blocked';
  }
  const result = await promptTransaction(async (tx) => {
    const session = await tx.agentSession.findFirst({
      where: { id: sessionId, workspace: { status: 'READY', archiveIncomplete: false } },
      select: { id: true },
    });
    if (!session || stopping.has(sessionId)) {
      return 'blocked';
    }
    if ('id' in input) {
      return resolveAttempt(tx, input);
    }
    const { hold } = await sessionAuthority(tx, sessionId);
    if (input.startNew || (hold && ['startup', 'delivery', 'missing'].includes(hold))) {
      return resumeDelivery(tx, input);
    }
    return resumeAuthority(tx, {
      sessionId,
      generation: input.generation,
      revision: input.revision,
    });
  });
  if (result === 'resolved') {
    // A concurrent stop may already have revoked this decision's generation.
    if (!stopping.has(sessionId) && epochs.get(sessionId) === epoch) {
      epochs.set(sessionId, input.generation);
    }
    await projectQueue(sessionId, domain);
    void ports.sessionDispatchService.tryDispatchNextMessage(sessionId).catch(() => {
      /* Periodic scan retries the wake. */
    });
  }
  return result;
}
