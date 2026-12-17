import type { ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DataOwner } from '@/backend/lib/data-directory-lock';
import { readGroupIdentity, stopVerifiedGroup } from '@/backend/lib/owned-process-group';
import { createLogger } from '@/backend/services/logger.service';
import { runtimeOwnerAccessor as records } from '@/backend/services/session/resources/agent-session.accessor';
import {
  promptTransaction,
  unsettledAttempts,
  requiresExistingConversation,
  reviewPromptBindings,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { isPromptAttemptActive } from '@/backend/services/session/service/store/human-attempt-activity';
import { assertPromptAuthority } from '@/backend/services/session/service/store/human-prompt-decisions';

const logger = createLogger('acp-runtime-ownership');
const unverified =
  'Cannot verify the previous agent process. Check the adapter and its process group before restarting this session.';
type RuntimeAvailability = 'available' | 'busy' | 'unverified';
type Signal = (target: number, signal: NodeJS.Signals | 0) => unknown;
type RecoveryOptions = { platform?: NodeJS.Platform; signal?: Signal; startup?: boolean };

function groupAbsent(
  pid: number,
  signal: Signal = (target, value) => process.kill(target, value)
): boolean {
  try {
    signal(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Only startup may retire an adapter from a prior backend under the same supervisor. */
export async function ensureExclusiveRuntime(
  sessionId: string,
  owner: DataOwner,
  options: RecoveryOptions = {}
): Promise<RuntimeAvailability> {
  owner.assertCurrent();
  const row = await records.read(sessionId);
  const {
    runtimeOwnerId: prior,
    runtimeIncarnationId: incarnation,
    runtimeGroupId: pid,
    runtimeStartedAt: start,
  } = row;
  const block = async (): Promise<'unverified'> => {
    owner.assertCurrent();
    await records.block(sessionId, row, unverified);
    return 'unverified';
  };
  owner.assertCurrent();
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux' && platform !== 'darwin') {
    return block();
  }
  if (Object.values(row).every((value) => value === null)) {
    return 'available';
  }
  const current = prior === owner.id;
  if (!prior || !incarnation || !(current || prior === owner.predecessorId)) {
    return block();
  }
  if (!pid || pid <= 1 || !start) {
    return current && !options.startup && !row.runtimeBlockReason ? 'busy' : block();
  }
  if (!groupAbsent(pid, options.signal)) {
    const verifyLeader = () => readGroupIdentity(pid) === start;
    if (!verifyLeader()) {
      return block();
    }
    if (current && !options.startup) {
      return 'busy';
    }
    const stopped = await stopVerifiedGroup(pid, {
      signal: options.signal,
      assertOwned: () => owner.assertCurrent(),
      verifyLeader,
    });
    if (stopped !== 'LOCAL_RUNTIME_GROUP_STOPPED') {
      return block();
    }
  }
  owner.assertCurrent();
  return (await records.release(sessionId, prior, incarnation)) ? 'available' : 'busy';
}

export async function prepareRuntimeOwnership(owner: DataOwner) {
  for (const { id } of await records.list()) {
    const result = await ensureExclusiveRuntime(id, owner, { startup: true });
    if (result !== 'available') {
      logger.warn(unverified, { sessionId: id });
    }
  }
  return {
    id: owner.id,
    requiresExistingConversation,
    preparePrompt: async (sessionId: string, runtimeId: string, steering: boolean) => {
      const { authority, pending } = await promptTransaction(async (tx) => {
        await reviewPromptBindings(tx, sessionId);
        return {
          authority: await tx.promptAuthority.findUnique({ where: { sessionId } }),
          pending: await unsettledAttempts(tx, sessionId),
        };
      });
      return () => {
        owner.assertCurrent();
        if (authority) {
          assertPromptAuthority(sessionId, authority.generation);
        }
        if (
          authority?.hold ||
          pending.some(
            (item) =>
              !steering ||
              item.mode !== 'turn' ||
              item.runtimeId !== runtimeId ||
              !isPromptAttemptActive(item.id)
          )
        ) {
          throw new Error('Prompt delivery needs review.');
        }
      };
    },
    assertCurrent: () => owner.assertCurrent(),
    ensureExclusive: (sessionId: string) => ensureExclusiveRuntime(sessionId, owner),
    reserve: (sessionId: string, incarnationId: string) =>
      reserveRuntime(sessionId, owner, incarnationId),
  };
}

export async function reserveRuntime(sessionId: string, owner: DataOwner, incarnationId: string) {
  const availability = await ensureExclusiveRuntime(sessionId, owner);
  if (availability === 'unverified') {
    throw new Error(unverified);
  }
  owner.assertCurrent();
  if (
    availability !== 'available' ||
    !(await records.reserve(sessionId, owner.id, incarnationId))
  ) {
    throw new Error('An agent is already starting or running for this session.');
  }
  let groupId: number | undefined;
  const release = async () => {
    owner.assertCurrent();
    if (groupId && !groupAbsent(groupId)) {
      return;
    }
    await records.release(sessionId, owner.id, incarnationId);
  };
  return {
    release,
    async register(child: ChildProcess) {
      const pid = child.pid;
      if (!pid) {
        throw new Error('Agent adapter failed to spawn.');
      }
      groupId = pid;
      const exited = async () => {
        // Provider descendants may take a little longer to exit than the adapter.
        // If they remain, preserve the record for the next ownership check.
        for (let i = 0; i < 50 && !groupAbsent(pid); i++) {
          await sleep(100);
        }
        await release();
      };
      child.once(
        'exit',
        () =>
          void exited().catch(() => logger.warn('Could not clear agent ownership', { sessionId }))
      );
      owner.assertCurrent();
      const start = readGroupIdentity(pid);
      if (!start || !(await records.register(sessionId, owner.id, incarnationId, pid, start))) {
        throw new Error(unverified);
      }
      owner.assertCurrent();
    },
  };
}
