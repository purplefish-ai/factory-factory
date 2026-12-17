import { type ChildProcess, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseLinuxStat } from './worktree-process-sweep';
type OwnedProcessGroup = { child: ChildProcess; ownedProcessGroup?: number };

/** Proves only disappearance of the currently owned local group, never external effects. */
export async function stopOwnedProcessGroup(
  handle: OwnedProcessGroup,
  options: {
    signal?: (pid: number, signal: NodeJS.Signals | 0) => unknown;
    platform?: NodeJS.Platform;
    timeoutMs?: number;
    assertOwned?: () => void;
  } = {}
): Promise<'LOCAL_RUNTIME_GROUP_STOPPED' | 'UNKNOWN'> {
  const groupPid = ownedGroupPid(handle, options.platform ?? process.platform);
  if (!groupPid) {
    return 'UNKNOWN';
  }
  return stopVerifiedGroup(groupPid, options);
}

export async function stopVerifiedGroup(
  groupPid: number,
  options: {
    signal?: (pid: number, signal: NodeJS.Signals | 0) => unknown;
    timeoutMs?: number;
    assertOwned?: () => void;
    verifyLeader?: () => boolean;
  }
) {
  if (!Number.isSafeInteger(groupPid) || groupPid <= 1) {
    return 'UNKNOWN';
  }
  const signal = options.signal ?? ((target, value) => process.kill(target, value));
  const probe = (allowPermissionUncertainty = false): 'PRESENT' | 'ABSENT' | 'UNCERTAIN' => {
    options.assertOwned?.();
    try {
      signal(-groupPid, 0);
      return 'PRESENT';
    } catch (error) {
      return resolveProbeError(error, allowPermissionUncertainty);
    }
  };
  const timeout = Math.max(1, Math.min(options.timeoutMs ?? 5000, 10_000));
  const deadline = Date.now() + timeout;
  try {
    if (probe() === 'ABSENT') {
      return 'LOCAL_RUNTIME_GROUP_STOPPED';
    }
    options.assertOwned?.();
    if (options.verifyLeader && !options.verifyLeader()) {
      return 'UNKNOWN';
    }
    signal(-groupPid, 'SIGTERM');
    return await waitForGroupDisappearance(
      probe,
      () => {
        options.assertOwned?.();
        if (!options.verifyLeader || options.verifyLeader()) {
          signal(-groupPid, 'SIGKILL');
        }
      },
      deadline,
      timeout
    );
  } catch {
    return 'UNKNOWN';
  }
}

function ownedGroupPid(handle: OwnedProcessGroup, platform: NodeJS.Platform): number | undefined {
  const pid = handle.ownedProcessGroup;
  return platform !== 'win32' && pid !== undefined && pid > 1 && pid === handle.child.pid
    ? pid
    : undefined;
}

function resolveProbeError(
  error: unknown,
  allowPermissionUncertainty: boolean
): 'ABSENT' | 'UNCERTAIN' {
  if (error instanceof Error && 'code' in error) {
    if (error.code === 'ESRCH') {
      return 'ABSENT';
    }
    if (allowPermissionUncertainty && error.code === 'EPERM') {
      return 'UNCERTAIN';
    }
  }
  throw error;
}

async function waitForGroupDisappearance(
  probe: (allowPermissionUncertainty: boolean) => 'PRESENT' | 'ABSENT' | 'UNCERTAIN',
  escalate: () => void,
  deadline: number,
  timeout: number
): Promise<'LOCAL_RUNTIME_GROUP_STOPPED' | 'UNKNOWN'> {
  let escalated = false;
  while (true) {
    // A post-signal EPERM is uncertainty, never disappearance or permission to escalate.
    const state = probe(true);
    if (state === 'ABSENT') {
      return 'LOCAL_RUNTIME_GROUP_STOPPED';
    }
    if (state === 'PRESENT' && !escalated && Date.now() >= deadline - timeout / 2) {
      escalate();
      escalated = true;
    }
    if (Date.now() >= deadline) {
      return probe(true) === 'ABSENT' ? 'LOCAL_RUNTIME_GROUP_STOPPED' : 'UNKNOWN';
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(20, Math.max(1, deadline - Date.now())))
    );
  }
}

/** Observe a live group leader, never just another member with a matching PID. */
export function readGroupIdentity(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    return undefined;
  }
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat
        .slice(stat.lastIndexOf(')') + 1)
        .trim()
        .split(/\s+/);
      const start = parseLinuxStat(stat)?.startedAt;
      if (start && fields[0] !== 'Z' && Number(fields[2]) === pid) {
        return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${start}`;
      }
    }
    if (process.platform === 'darwin') {
      const output = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pgid=,stat=,lstart='], {
        encoding: 'utf8',
        env: { LC_ALL: 'C', TZ: 'UTC' },
        timeout: 5000,
      });
      const match = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(output);
      if (Number(match?.[1]) === pid && !match?.[2]?.startsWith('Z')) {
        return match?.[3];
      }
    }
  } catch {
    // A vanished or unreadable leader gives no authority to signal its group.
  }
  return undefined;
}
