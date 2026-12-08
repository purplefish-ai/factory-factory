import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import type { HostProcess } from '@/backend/services/host-metrics';
import { JobRunner } from '@/backend/services/job-runner.service';
import type { IdleSuspensionCheck } from '@/backend/services/session';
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
  }: {
    workspaces?: Record<string, IdleSessionWorkspace>;
    processes?: HostProcess[] | Error;
    runner?: JobRunner;
  } = {}
) {
  const readProcesses = vi.fn(async () => {
    if (processes instanceof Error) {
      throw processes;
    }
    return processes;
  });
  const checkSessions = vi.fn(async () => checks);
  const job = new IdleSessionSuspension(
    { checkSessions, findWorkspace: (id) => workspaces[id], readProcesses },
    runner
  );
  return { job, readProcesses, checkSessions };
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
        eligible('idle-long', IDLE_SUSPENSION_THRESHOLDS_MS.idle),
        eligible('idle-short', IDLE_SUSPENSION_THRESHOLDS_MS.idle - 1),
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
