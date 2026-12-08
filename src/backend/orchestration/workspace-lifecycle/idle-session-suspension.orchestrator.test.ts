import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import type { HostProcess } from '@/backend/services/host-metrics';
import { JobRunner } from '@/backend/services/job-runner.service';
import type { IdleSuspendChecks, IdleSuspensionCheck } from '@/backend/services/session';
import {
  hasShellDescendant,
  IDLE_SUSPENSION_THRESHOLDS_MS,
  type IdleSessionWorkspace,
  IdleSessionSuspension,
} from './idle-session-suspension.orchestrator';

const MINUTE = 60_000;

function proc(pid: number, ppid: number, command: string): HostProcess {
  return { pid, ppid, cpuPercent: 0, memoryBytes: 0, command };
}

/** An idle Claude session as `ps` shows it: adapter, CLI, workspace MCP server. */
const quietTree = [
  proc(100, 1, '/usr/local/bin/node'),
  proc(101, 100, '/path/to/claude'),
  proc(102, 101, '/usr/local/bin/node'),
];

function eligible(
  sessionId: string,
  idleMs: number,
  extra: Partial<Extract<IdleSuspensionCheck, { eligible: true }>> = {}
): IdleSuspensionCheck {
  return { sessionId, eligible: true, idleMs, browseOnly: false, pid: 100, ...extra };
}

function suspension(
  checks: IdleSuspensionCheck[],
  {
    workspaces = {},
    processes = quietTree,
    runner = new JobRunner(),
    minutes = 30,
    recheck,
    quiescent = true,
  }: {
    workspaces?: Record<string, IdleSessionWorkspace>;
    processes?: HostProcess[] | Error;
    runner?: JobRunner;
    minutes?: number | null;
    recheck?: (sessionId: string) => IdleSuspensionCheck;
    quiescent?: boolean;
  } = {}
) {
  const readProcesses = vi.fn(async () => {
    if (processes instanceof Error) {
      throw processes;
    }
    return processes;
  });
  const checkSessions = vi.fn(async (_signal: AbortSignal) => checks);
  const checkSession = vi.fn(
    async (sessionId: string) =>
      recheck?.(sessionId) ??
      checks.find((check) => check.sessionId === sessionId) ?? {
        sessionId,
        eligible: false as const,
        reason: 'not_running' as const,
      }
  );
  const isQuiescentNow = vi.fn((_sessionId: string) => quiescent);
  const getSuspendMinutes = vi.fn(async (): Promise<number | null> => minutes);
  const suspend = vi.fn(
    async (_sessionId: string, checks: IdleSuspendChecks) =>
      (await checks.stillIdle()) && checks.quiescentNow()
  );
  const dispatchQueued = vi.fn(async (_sessionId: string) => undefined);
  const job = new IdleSessionSuspension(
    {
      getSuspendMinutes,
      checkSessions,
      checkSession,
      isQuiescentNow,
      suspend,
      dispatchQueued,
      findWorkspace: (id) => workspaces[id],
      readProcesses,
    },
    runner
  );
  return {
    job,
    getSuspendMinutes,
    readProcesses,
    checkSessions,
    checkSession,
    isQuiescentNow,
    suspend,
    dispatchQueued,
  };
}

const signal = new AbortController().signal;

describe('hasShellDescendant', () => {
  it('ignores the provider CLI and MCP servers spawned directly', () => {
    expect(hasShellDescendant(100, quietTree)).toBe(false);
  });

  it.each(['/bin/zsh', '/bin/bash', 'sh', '-zsh'])(
    'finds a %s anywhere below the adapter',
    (shell) => {
      expect(
        hasShellDescendant(100, [...quietTree, proc(200, 101, shell), proc(201, 200, 'sleep')])
      ).toBe(true);
    }
  );

  it('looks only below the given adapter', () => {
    expect(hasShellDescendant(100, [...quietTree, proc(300, 1, '/bin/zsh')])).toBe(false);
  });

  it('survives a ppid cycle in a racing ps snapshot', () => {
    expect(
      hasShellDescendant(100, [
        proc(101, 102, 'node'),
        proc(102, 101, 'node'),
        proc(101, 100, 'node'),
      ])
    ).toBe(false);
  });
});

describe('IdleSessionSuspension', () => {
  it('applies the general, terminal-PR and browse-only thresholds', async () => {
    const { job } = suspension(
      [
        eligible('idle-long', 30 * MINUTE),
        eligible('idle-short', 30 * MINUTE - 1),
        eligible('merged', IDLE_SUSPENSION_THRESHOLDS_MS.terminalPr),
        eligible('closed', IDLE_SUSPENSION_THRESHOLDS_MS.terminalPr),
        eligible('open', IDLE_SUSPENSION_THRESHOLDS_MS.terminalPr),
        eligible('browse', IDLE_SUSPENSION_THRESHOLDS_MS.browseOnly, { browseOnly: true }),
        eligible('browse-short', IDLE_SUSPENSION_THRESHOLDS_MS.browseOnly - 1, {
          browseOnly: true,
        }),
      ],
      {
        workspaces: {
          merged: { workspaceId: 'ws-merged', prState: 'MERGED' },
          closed: { workspaceId: 'ws-closed', prState: 'CLOSED' },
          open: { workspaceId: 'ws-open', prState: 'OPEN' },
        },
      }
    );

    const candidates = await job.findCandidates(signal);
    expect(
      candidates.map(({ sessionId, workspaceId, thresholdMs }) => [
        sessionId,
        workspaceId,
        thresholdMs,
      ])
    ).toEqual([
      ['idle-long', null, 30 * MINUTE],
      ['merged', 'ws-merged', 10 * MINUTE],
      ['closed', 'ws-closed', 10 * MINUTE],
      ['browse', null, 5 * MINUTE],
    ]);
  });

  it('uses the setting as the general threshold and caps the shorter ones at it', async () => {
    const checks = [
      eligible('idle', 7 * MINUTE),
      eligible('merged', 7 * MINUTE),
      eligible('browse', 7 * MINUTE, { browseOnly: true }),
    ];
    const workspaces = { merged: { workspaceId: 'ws', prState: 'MERGED' as const } };

    const tight = suspension(checks, { workspaces, minutes: 6 });
    expect(
      (await tight.job.findCandidates(signal)).map((c) => [c.sessionId, c.thresholdMs])
    ).toEqual([
      ['idle', 6 * MINUTE],
      ['merged', 6 * MINUTE],
      ['browse', 5 * MINUTE],
    ]);

    const loose = suspension(checks, { workspaces, minutes: 120 });
    expect((await loose.job.findCandidates(signal)).map((c) => c.sessionId)).toEqual(['browse']);
  });

  it('suspends nothing when the setting is off', async () => {
    const { job, checkSessions, suspend } = suspension([eligible('quiet', 600 * MINUTE)], {
      minutes: null,
    });

    await job.run(signal);

    expect(checkSessions).not.toHaveBeenCalled();
    expect(suspend).not.toHaveBeenCalled();
  });

  it('suspends each candidate and dispatches anything queued meanwhile', async () => {
    const { job, suspend, dispatchQueued, checkSession } = suspension([
      eligible('quiet', 45 * MINUTE),
      eligible('fresh', MINUTE),
    ]);

    await job.run(signal);

    expect(suspend).toHaveBeenCalledTimes(1);
    expect(suspend).toHaveBeenCalledWith('quiet', {
      stillIdle: expect.any(Function),
      quiescentNow: expect.any(Function),
    });
    await expect(suspend.mock.results[0]?.value).resolves.toBe(true);
    expect(checkSession).toHaveBeenCalledWith('quiet');
    expect(dispatchQueued).toHaveBeenCalledWith('quiet');
    expect(dispatchQueued).not.toHaveBeenCalledWith('fresh');
  });

  it('declines under the reservation when the session woke up, and still dispatches', async () => {
    const { job, suspend, dispatchQueued } = suspension([eligible('woke', 45 * MINUTE)], {
      recheck: (sessionId) => ({ sessionId, eligible: false, reason: 'queued_messages' }),
    });

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
    expect(dispatchQueued).toHaveBeenCalledWith('woke');
  });

  it('declines under the reservation when a shell started under the adapter', async () => {
    const processes = [...quietTree];
    const { job, suspend } = suspension([eligible('started', 45 * MINUTE)], { processes });
    // The first read finds the tree quiet; by the recheck a tool started.
    suspend.mockImplementationOnce(async (_id, checks) => {
      processes.push(proc(200, 101, '/bin/zsh'));
      return checks.stillIdle();
    });

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
  });

  it('declines when the session was active again since it was found idle', async () => {
    const { job, suspend } = suspension([eligible('chatty', 45 * MINUTE)], {
      recheck: (sessionId) => eligible(sessionId, 0),
    });

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
  });

  it('declines when the setting was turned off after the session was found', async () => {
    const { job, suspend, getSuspendMinutes } = suspension([eligible('quiet', 45 * MINUTE)]);
    getSuspendMinutes.mockResolvedValueOnce(30).mockResolvedValue(null);

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
  });

  it('declines when the workspace PR reopened after the session was found', async () => {
    const workspaces: Record<string, IdleSessionWorkspace> = {
      merged: { workspaceId: 'ws', prState: 'MERGED' },
    };
    const { job, suspend } = suspension([eligible('merged', 15 * MINUTE)], { workspaces });
    suspend.mockImplementationOnce(async (_id, checks) => {
      workspaces.merged = { workspaceId: 'ws', prState: 'OPEN' };
      return (await checks.stillIdle()) && checks.quiescentNow();
    });

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
  });

  it('passes the same-tick check through to the suspend', async () => {
    const { job, suspend, isQuiescentNow, dispatchQueued } = suspension(
      [eligible('busy', 45 * MINUTE)],
      { quiescent: false }
    );

    await job.run(signal);

    await expect(suspend.mock.results[0]?.value).resolves.toBe(false);
    expect(isQuiescentNow).toHaveBeenCalledWith('busy');
    expect(dispatchQueued).toHaveBeenCalledWith('busy');
  });

  it('does not dispatch once shutdown aborts the run', async () => {
    const controller = new AbortController();
    const { job, suspend, dispatchQueued } = suspension([eligible('quiet', 45 * MINUTE)]);
    suspend.mockImplementationOnce(async () => {
      controller.abort();
      return true;
    });

    await job.run(controller.signal);

    expect(dispatchQueued).not.toHaveBeenCalled();
  });

  it('keeps going after one suspension fails', async () => {
    const { job, suspend, dispatchQueued } = suspension([
      eligible('broken', 45 * MINUTE),
      eligible('quiet', 45 * MINUTE),
    ]);
    suspend.mockRejectedValueOnce(new Error('database is locked'));

    await job.run(signal);

    expect(suspend).toHaveBeenCalledTimes(2);
    expect(dispatchQueued).toHaveBeenCalledWith('broken');
    expect(dispatchQueued).toHaveBeenCalledWith('quiet');
  });

  it('hands its abort signal to the session scan and skips it once aborted', async () => {
    const controller = new AbortController();
    const { job, checkSessions } = suspension([eligible('quiet', 45 * MINUTE)]);

    await job.findCandidates(controller.signal);
    expect(checkSessions).toHaveBeenCalledWith(controller.signal);

    controller.abort();
    await expect(job.findCandidates(controller.signal)).resolves.toEqual([]);
    expect(checkSessions).toHaveBeenCalledTimes(1);
  });

  it('skips sessions the session capsule found busy', async () => {
    const { job, readProcesses } = suspension([
      { sessionId: 'busy', eligible: false, reason: 'background_work' },
    ]);

    await expect(job.findCandidates(signal)).resolves.toEqual([]);
    expect(readProcesses).not.toHaveBeenCalled();
  });

  it('skips a session with a shell under its adapter', async () => {
    const { job } = suspension([eligible('looping', 60 * MINUTE)], {
      processes: [...quietTree, proc(200, 101, '/bin/zsh'), proc(201, 200, 'sleep')],
    });

    await expect(job.findCandidates(signal)).resolves.toEqual([]);
  });

  it('suspends nothing when the process table cannot be read', async () => {
    const { job } = suspension([eligible('quiet', 60 * MINUTE)], {
      processes: new Error('ps: not found'),
    });

    await expect(job.findCandidates(signal)).resolves.toEqual([]);
  });

  it('reports nothing once its run is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { job, readProcesses } = suspension([eligible('quiet', 60 * MINUTE)]);

    await expect(job.findCandidates(controller.signal)).resolves.toEqual([]);
    expect(readProcesses).not.toHaveBeenCalled();
  });

  describe('as a job', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('checks live sessions every interval once started, and not after stop', async () => {
      const runner = new JobRunner();
      const { job, checkSessions } = suspension([], { runner });
      job.start();

      await vi.advanceTimersByTimeAsync(SERVICE_INTERVAL_MS.idleSessionSuspension);
      expect(checkSessions).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(SERVICE_INTERVAL_MS.idleSessionSuspension);
      expect(checkSessions).toHaveBeenCalledTimes(2);

      await job.stop();
      await vi.advanceTimersByTimeAsync(SERVICE_INTERVAL_MS.idleSessionSuspension * 3);
      expect(checkSessions).toHaveBeenCalledTimes(2);
    });
  });
});
