import type { ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DataOwner } from '@/backend/lib/data-directory-lock';
import { readGroupIdentity } from '@/backend/lib/owned-process-group';
import {
  windowsProcessIdentity,
  windowsBootIdentity,
  laterWindowsTime,
} from '@/backend/lib/windows-process-identity';
import { createLogger } from '@/backend/services/logger.service';
import {
  promptTransaction,
  requiresExistingConversation,
  reviewPromptBindings,
  checkReplacement,
  recordConversation,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { runtimeOwnerAccessor as records } from '@/backend/services/session/resources/runtime-owner.accessor';
import { PromptGateError } from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import { isPromptAttemptActive } from '@/backend/services/session/service/store/human-attempt-activity';
import { assertPromptAuthority } from '@/backend/services/session/service/store/human-prompt-decisions';

const logger = createLogger('acp-runtime-ownership');
const unverified =
  'Cannot verify the previous agent process. Check the adapter and its process group before restarting this session.';
type RuntimeAvailability = 'available' | 'busy' | 'unverified';
type Probe = (target: number, signal: 0) => unknown;
type RecoveryOptions = {
  platform?: NodeJS.Platform;
  signal?: Probe;
  startup?: boolean;
  deadline?: number;
};

function groupAbsent(
  pid: number,
  signal: Probe = (target, value) => process.kill(target, value)
): boolean {
  try {
    signal(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// All adapters lose their stdin together. Bound startup by one grace period,
// even if several sessions still have descendants in their process groups.
const EXIT_GRACE_MS = 5000;

function verifiedWindowsRestart(
  options: RecoveryOptions,
  current: boolean,
  group: number | null,
  startedAt: string | null
) {
  return (
    !current &&
    options.startup &&
    group === null &&
    startedAt &&
    laterWindowsTime(startedAt, windowsBootIdentity())
  );
}

/** A historical group number never grants permission to signal a process. */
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
  if (!['linux', 'darwin', 'win32'].includes(platform)) {
    return block();
  }
  if (Object.values(row).every((value) => value === null)) {
    return 'available';
  }
  if (row.providerProcessPid !== null) {
    return block();
  }
  const current = prior === owner.id;
  if (!prior || !incarnation) {
    return block();
  }
  if (platform === 'win32') {
    // PID disappearance cannot exclude surviving descendants. A later boot of
    // this installation proves that the adapter and all its children exited.
    if (verifiedWindowsRestart(options, current, pid, start)) {
      owner.assertCurrent();
      return (await records.release(sessionId, prior, incarnation, row)) ? 'available' : 'busy';
    }
    return current && !options.startup && !row.runtimeBlockReason ? 'busy' : block();
  }
  if (!current && prior !== owner.predecessorId) {
    return block();
  }
  if (!pid || pid <= 1 || !Number.isSafeInteger(pid) || !start) {
    return current && !options.startup && !row.runtimeBlockReason ? 'busy' : block();
  }
  // Let the old adapter exit on EOF. A matching process start time cannot
  // prevent PID reuse between a check and a signal, including on macOS.
  const deadline = options.deadline ?? Date.now() + EXIT_GRACE_MS;
  while (!groupAbsent(pid, options.signal)) {
    if (!options.startup) {
      return current && !row.runtimeBlockReason ? 'busy' : block();
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return block();
    }
    await sleep(Math.min(50, remaining));
    owner.assertCurrent();
  }
  owner.assertCurrent();
  return (await records.release(sessionId, prior, incarnation, row)) ? 'available' : 'busy';
}

export async function prepareRuntimeOwnership(owner: DataOwner) {
  const deadline = Date.now() + EXIT_GRACE_MS;
  for (const { id } of await records.list()) {
    const result = await ensureExclusiveRuntime(id, owner, { startup: true, deadline });
    if (result !== 'available') {
      logger.warn(unverified, { sessionId: id });
    }
  }
  return {
    id: owner.id,
    requiresExistingConversation,
    checkReplacement,
    recordConversation,
    preparePrompt: async (
      sessionId: string,
      runtimeId: string,
      steering: boolean,
      tracked = false
    ) => {
      const authority = await promptTransaction(async (tx) => {
        await reviewPromptBindings(tx, sessionId);
        if (!tracked) {
          await recordConversation(sessionId, null, tx);
        }
        return tx.promptAuthority.findUnique({
          where: { sessionId },
          select: { generation: true },
        });
      });
      return (attemptId?: string) => {
        owner.assertCurrent();
        if (authority) {
          assertPromptAuthority(sessionId, authority.generation);
        }
        const rows = records.readPromptGate(owner.databasePath, sessionId);
        if (rows[0]?.generation !== authority?.generation) {
          throw new PromptGateError('generation');
        }
        if (attemptId !== undefined && !rows.some((row) => row.id === attemptId)) {
          throw new PromptGateError('missing-attempt');
        }
        for (const item of rows) {
          if (item.hold !== null) {
            throw new PromptGateError('hold');
          }
          if (item.id === null) {
            continue;
          }
          if (typeof item.id !== 'string' || !isPromptAttemptActive(item.id)) {
            throw new PromptGateError('inactive-attempt');
          }
          if (item.runtimeId !== runtimeId) {
            throw new PromptGateError('runtime');
          }
          if (item.id !== attemptId && !(steering && item.mode === 'turn')) {
            throw new PromptGateError('other-attempt');
          }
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
  let awaitingChildExit = false;
  const release = async () => {
    owner.assertCurrent();
    if (awaitingChildExit || (groupId && !groupAbsent(groupId))) {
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
      const windows = process.platform === 'win32';
      awaitingChildExit = windows;
      groupId = windows ? undefined : pid;
      const exited = async () => {
        awaitingChildExit = false;
        // Provider descendants may take a little longer to exit than the adapter.
        // If they remain, preserve the record for the next ownership check.
        for (let i = 0; i < 50 && !windows && !groupAbsent(pid); i++) {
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
      const start = windows ? (windowsProcessIdentity(pid) ?? null) : readGroupIdentity(pid);
      if (
        start === undefined ||
        !(await records.register(sessionId, owner.id, incarnationId, groupId ?? null, start))
      ) {
        throw new Error(unverified);
      }
      owner.assertCurrent();
    },
  };
}
