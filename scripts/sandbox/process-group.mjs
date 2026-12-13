// Process listing, process identity and process-group shutdown.
//
// A process is identified by its pid and its start time (`ps -o lstart`), the
// way src/backend/lib/worktree-process-sweep.ts does: a pid whose start time
// changed has exited and its number may belong to someone else. Nothing here
// signals a pid without first matching both. A process group is a sandbox's
// only while its recorded leader lives, or while a member runs with the
// sandbox's BASE_DIR; group numbers are reused too.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** Parses `ps -A -o pid=,ppid=,pgid=,stat=,lstart=`; the start time is compared only for equality. */
export function parseProcessTable(output) {
  const processes = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line);
    if (match) {
      processes.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        pgid: Number(match[3]),
        zombie: match[4].startsWith('Z'),
        startedAt: match[5],
      });
    }
  }
  return processes;
}

/** The live (not zombie) process with this pid, or null. */
export function findProcess(processes, pid) {
  return processes.find((process) => process.pid === pid && !process.zombie) ?? null;
}

/** True when `identity.pid` is live and started at `identity.startedAt`. */
export function isSameProcess(processes, identity) {
  return (
    Boolean(identity?.startedAt) &&
    findProcess(processes, identity.pid)?.startedAt === identity.startedAt
  );
}

/**
 * Live processes in the group plus their descendants, which can leave the
 * group (provider adapters run in their own process groups).
 */
export function collectGroupProcesses(processes, pgid) {
  const live = processes.filter((process) => !process.zombie);
  const found = new Set(live.filter((process) => process.pgid === pgid).map((p) => p.pid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const process of live) {
      if (!found.has(process.pid) && found.has(process.ppid)) {
        found.add(process.pid);
        grew = true;
      }
    }
  }
  return found;
}

/**
 * @typedef {{ pid: number, ppid: number, pgid: number, zombie: boolean, startedAt: string }} ProcessEntry
 * @typedef {object} ProcessSystem
 * @property {() => ProcessEntry[]} listProcesses
 * @property {(target: number, signal: string) => boolean | void} signal false when the target was already gone
 * @property {(ms: number) => Promise<unknown>} sleep
 * @property {() => number} now
 * @property {(entry: string, pids: number[] | null) => number[]} processesWithEnvironment
 *   Those of `pids` (every process when null) whose environment holds `entry`
 *   (`NAME=value`) exactly.
 */

/** Environment matching for the real process table: /proc on Linux, `ps -E` on macOS. */
function processesWithEnvironment(entry, pids) {
  if (process.platform === 'linux') {
    const candidates =
      pids ??
      readdirSync('/proc')
        .filter((name) => /^\d+$/.test(name))
        .map(Number);
    return candidates.filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(entry);
      } catch {
        return false;
      }
    });
  }
  if (pids?.length === 0) {
    return [];
  }
  // `ps -E` appends the environment to the command, space-separated, one line
  // per process (a newline in a value is printed as \012). An entry matches
  // between spaces, so a value with spaces still matches whole.
  let output;
  try {
    output = execFileSync(
      'ps',
      ['-E', '-ww', '-o', 'pid=,command=', ...(pids ? ['-p', pids.join(',')] : ['-A'])],
      { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }
    );
  } catch (error) {
    // `ps -p` exits 1 when none of the listed processes exists any longer.
    if (error?.status !== 1 || typeof error.stdout !== 'string') {
      throw error;
    }
    output = error.stdout;
  }
  const found = matchingRows(output, entry);
  // The row holds the arguments too: a process given the entry as an argument (a `grep`, say)
  // matches without carrying it. Drop any whose arguments alone, without -E, match.
  return found.length === 0 ? [] : found.filter((pid) => !argumentMatches(entry, found).has(pid));
}

/** Pids of `ps -o pid=,command=` rows that hold `entry` between spaces. */
function matchingRows(output, entry) {
  const found = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+) (.*)$/.exec(line);
    if (match && ` ${match[2]} `.includes(` ${entry} `)) {
      found.push(Number(match[1]));
    }
  }
  return found;
}

/** Those of `pids` whose command line alone holds `entry`. */
function argumentMatches(entry, pids) {
  let output;
  try {
    output = execFileSync('ps', ['-ww', '-o', 'pid=,command=', '-p', pids.join(',')], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' },
    });
  } catch (error) {
    if (error?.status !== 1 || typeof error.stdout !== 'string') {
      throw error;
    }
    output = error.stdout;
  }
  return new Set(matchingRows(output, entry));
}

/** @type {ProcessSystem} */
export const realSystem = {
  listProcesses: () =>
    parseProcessTable(
      execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,lstart='], {
        encoding: 'utf8',
        // `lstart` is local time in the locale's format: fix both, so the same
        // process reads the same in the launcher and in any `--clean`.
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
      })
    ),
  signal: (target, signal) => {
    try {
      process.kill(target, signal);
      return true;
    } catch (error) {
      if (error?.code !== 'ESRCH') {
        throw error;
      }
      return false;
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  processesWithEnvironment,
};

/** The environment entry every process of the sandbox at `baseDir` carries. */
export const sandboxEnvironmentEntry = (baseDir) => `BASE_DIR=${baseDir}`;

/** How long a stop waits after SIGTERM before SIGKILL. */
export const STOP_GRACE_MS = 15_000;

/** This process's own start time, for sandbox.json. */
export function ownIdentity(system = realSystem) {
  const self = findProcess(system.listProcesses(), process.pid);
  if (!self) {
    throw new Error('Cannot read this process in the process table.');
  }
  return { pid: self.pid, startedAt: self.startedAt };
}

/**
 * Whether the live group `pgid` is this sandbox's: its recorded leader is alive
 * with its recorded start time, or a live member runs with the sandbox's
 * BASE_DIR. Otherwise the number belongs to someone else (a group ID is reused
 * once its last member exits, and a stranger's leader can exit before its
 * members), and nothing in it may be signalled.
 *
 * @param {ProcessEntry[]} processes
 * @param {number} pgid
 * @param {{ leaderStartedAt?: string | null, baseDir?: string | null }} identity
 * @param {Pick<ProcessSystem, 'processesWithEnvironment'>} system
 */
export function isOwnGroup(processes, pgid, { leaderStartedAt, baseDir }, system) {
  if (leaderStartedAt && isSameProcess(processes, { pid: pgid, startedAt: leaderStartedAt })) {
    return true;
  }
  const members = processes.filter((p) => p.pgid === pgid && !p.zombie).map((p) => p.pid);
  return (
    Boolean(baseDir) &&
    members.length > 0 &&
    system.processesWithEnvironment(sandboxEnvironmentEntry(baseDir), members).length > 0
  );
}

/**
 * Stops every live process whose environment holds `entry` exactly (a sandbox's
 * `BASE_DIR=…`), other than those in `exclude`: SIGTERM, then SIGKILL after
 * `graceMs`. A backend killed in restart mode leaves its children running
 * outside the server's process group, reparented, so only their environment
 * still ties them to the sandbox. Each is tracked by pid and start time from
 * the listing that found it, and the table is read again before each signal;
 * only those still matching are signalled or waited for.
 * Resolves with the pids it signalled (not those that exited, or whose pid was
 * reused, before their turn); rejects if any survives SIGKILL.
 *
 * @param {string} entry
 * @param {{ system?: ProcessSystem, exclude?: number[], graceMs?: number, killGraceMs?: number, pollMs?: number }} [options]
 * @returns {Promise<number[]>}
 */
export async function stopProcessesWithEnvironment(
  entry,
  {
    system = realSystem,
    exclude = [process.pid],
    graceMs = STOP_GRACE_MS,
    killGraceMs = 5000,
    pollMs = 200,
  } = {}
) {
  const tracked = new Map();
  const stopped = new Set();
  // Before each signal: a process can fork while the others wait out their grace period.
  const scan = () => {
    const listed = system.listProcesses();
    for (const pid of system.processesWithEnvironment(entry, null)) {
      const found = findProcess(listed, pid);
      if (found && !exclude.includes(pid) && !tracked.has(pid)) {
        tracked.set(pid, found.startedAt);
      }
    }
  };
  const remaining = () => {
    const processes = system.listProcesses();
    for (const [pid, startedAt] of tracked) {
      if (!isSameProcess(processes, { pid, startedAt })) {
        tracked.delete(pid);
      }
    }
    return [...tracked.keys()];
  };
  let survivors = [];
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    scan();
    for (const pid of remaining()) {
      if (system.signal(pid, signal) !== false) {
        stopped.add(pid);
      }
    }
    survivors = await waitForNone(remaining, signal === 'SIGTERM' ? graceMs : killGraceMs, {
      system,
      pollMs,
    });
    if (survivors.length === 0) {
      return [...stopped];
    }
  }
  throw new Error(`Processes still running after SIGKILL: ${survivors.join(', ')}`);
}

/**
 * Polls `remaining` until it is empty or `timeoutMs` has passed; resolves with what it last
 * listed. The caller reports that listing: one read after the deadline can be empty, when the
 * processes exited just after it, and would name none of them.
 *
 * @param {() => number[]} remaining
 * @param {number} timeoutMs
 * @param {{ system: Pick<ProcessSystem, 'now' | 'sleep'>, pollMs: number }} options
 * @returns {Promise<number[]>}
 */
async function waitForNone(remaining, timeoutMs, { system, pollMs }) {
  const deadline = system.now() + timeoutMs;
  for (;;) {
    const left = remaining();
    if (left.length === 0 || system.now() >= deadline) {
      return left;
    }
    await system.sleep(pollMs);
  }
}

/**
 * Stops every process in `pgid` and its descendants: SIGTERM, then SIGKILL
 * after `graceMs`. Ownership is `isOwnGroup` (the leader's start time, or
 * `baseDir` in a member's environment), checked on every listing while the
 * group has live members; once the group is someone else's it stays so. Each
 * process is tracked by pid and start time from the first listing (and from
 * later listings, for processes the group starts meanwhile); only those still
 * matching are signalled or waited for. Resolves with `{ owned: false }`
 * without signalling when the live group is not this sandbox's; otherwise once
 * none is left; rejects if any survives SIGKILL.
 *
 * @param {number} pgid
 * @param {{ system?: ProcessSystem, leaderStartedAt?: string | null, baseDir?: string | null, graceMs?: number, killGraceMs?: number, pollMs?: number }} [options]
 * @returns {Promise<{ owned: boolean }>}
 */
export async function stopProcessGroup(
  pgid,
  {
    system = realSystem,
    leaderStartedAt = null,
    baseDir = null,
    graceMs = STOP_GRACE_MS,
    killGraceMs = 5000,
    pollMs = 200,
  } = {}
) {
  if (!leaderStartedAt && !baseDir) {
    throw new Error(`Nothing identifies process group ${pgid} as this sandbox's.`);
  }
  const tracked = new Map();
  let groupOwned = true;
  const remaining = () => {
    const processes = system.listProcesses();
    if (processes.some((p) => p.pgid === pgid && !p.zombie)) {
      groupOwned &&= isOwnGroup(processes, pgid, { leaderStartedAt, baseDir }, system);
    }
    const byPid = new Map(processes.filter((p) => !p.zombie).map((p) => [p.pid, p]));
    for (const [pid, startedAt] of tracked) {
      if (byPid.get(pid)?.startedAt !== startedAt) {
        tracked.delete(pid);
      }
    }
    if (groupOwned) {
      for (const pid of collectGroupProcesses(processes, pgid)) {
        const entry = byPid.get(pid);
        // A newcomer joins only through the group or a tracked parent.
        if (!tracked.has(pid) && entry && (entry.pgid === pgid || tracked.has(entry.ppid))) {
          tracked.set(pid, entry.startedAt);
        }
      }
    }
    return [...tracked.keys()];
  };
  const signalAll = (signal) => {
    remaining();
    if (groupOwned) {
      system.signal(-pgid, signal);
    }
    for (const pid of remaining()) {
      system.signal(pid, signal);
    }
  };
  const waitForExit = (timeoutMs) => waitForNone(remaining, timeoutMs, { system, pollMs });
  if (remaining().length === 0) {
    return { owned: groupOwned };
  }
  signalAll('SIGTERM');
  if ((await waitForExit(graceMs)).length === 0) {
    return { owned: true };
  }
  signalAll('SIGKILL');
  const survivors = await waitForExit(killGraceMs);
  if (survivors.length > 0) {
    throw new Error(`Processes still running after SIGKILL: ${survivors.join(', ')}`);
  }
  return { owned: true };
}
