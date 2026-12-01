import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, rm, writeFile, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
const scriptProcess = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: scriptProcess.spawn,
}));
import {
  boundary,
  createEventDeliveryFixture,
  releaseEventBoundaries,
  waitForLaunchEvent,
} from '@/backend/orchestration/testing/event-delivery.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let h: Awaited<ReturnType<typeof createEventDeliveryFixture>>;
let init: (
  input: Parameters<
    typeof import('./event-workspace-init.orchestrator').initializeEventWorkspaceWorktree
  >[0]
) => ReturnType<
  typeof import('./event-workspace-init.orchestrator').initializeEventWorkspaceWorktree
>;
let worktreePath: string;
const initTasks = new Set<ReturnType<typeof init>>();
beforeEach(async () => {
  const native = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  scriptProcess.spawn.mockReset().mockImplementation(native.spawn);
  db = await createIntegrationDatabase();
  h = await createEventDeliveryFixture(db, 'CLAUDE', false);
  worktreePath = join(db.tempDir, `workspace-${h.claim.reservedWorkspaceId}`);
  await mkdir(worktreePath);
  // Controlled Git fixture: the pre-created directory holds test config, not a retained worktree.
  vi.spyOn(h.workspace.gitOpsService, 'prepareWorktreeCreation').mockResolvedValue({
    worktreePath,
    canonicalBasePath: await realpath(db.tempDir),
  });
  const module = await vi.importActual<typeof import('./event-workspace-init.orchestrator')>(
    './event-workspace-init.orchestrator'
  );
  // Admitted through the real provisioning queue, keeping each case's own deadline.
  init = (input) => {
    const task = module.initializeEventWorkspaceWorktree(input, {
      signal: input.signal,
      admitted: () => Promise.resolve(input.deadlineAt),
    });
    initTasks.add(task);
    void task.then(
      () => initTasks.delete(task),
      () => initTasks.delete(task)
    );
    return task;
  };
  vi.spyOn(h.workspace.gitOpsService, 'ensureBaseBranchExists').mockResolvedValue();
  vi.spyOn(h.workspace.gitOpsService, 'removeWorktree').mockImplementation(async (path) => {
    await rm(path, { recursive: true, force: true });
  });
  vi.spyOn(h.workspace.gitOpsService, 'confirmWorktreeAbsent').mockImplementation(
    async (path, project, expected) => {
      if ((await realpath(project.worktreeBasePath)) !== expected) {
        throw new Error('Changed canonical base');
      }
      try {
        await lstat(path);
        return false;
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return true;
        }
        throw error;
      }
    }
  );
  vi.spyOn(h.workspace.gitOpsService, 'createWorktree').mockResolvedValue({
    worktreePath,
    branchName: 'event-test',
  });
  const github = await vi.importActual<typeof import('@/backend/services/github')>(
    '@/backend/services/github'
  );
  vi.spyOn(github.githubCLIService, 'getAuthenticatedUsername').mockResolvedValue('fixture');
}, 30_000);
afterEach(async () => {
  try {
    releaseEventBoundaries();
    vi.useRealTimers();
    await Promise.allSettled([...initTasks]);
  } finally {
    vi.restoreAllMocks();
    await destroyIntegrationDatabase(db);
  }
});
const input = (signal = new AbortController().signal) => ({ claim: h.claim, signal });
it('requires positive canonical absence after owned removal resolves', async () => {
  const cancellation = new AbortController();
  vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(() => {
    cancellation.abort();
    return Promise.resolve({ worktreePath, branchName: 'owned' });
  });
  const proof = vi
    .spyOn(h.workspace.gitOpsService, 'confirmWorktreeAbsent')
    .mockRejectedValue(new Error('Canonical base is unavailable'));
  expect(await init(input(cancellation.signal))).toMatchObject({
    status: 'ABORTED',
    cleanup: 'UNKNOWN',
  });
  expect(h.workspace.gitOpsService.removeWorktree).toHaveBeenCalledOnce();
  expect(proof).toHaveBeenCalledWith(worktreePath, expect.any(Object), await realpath(db.tempDir));
});
it('initializes the reserved event workspace without default session startup or legacy auto-init', async () => {
  const linearContext = await vi.importActual<
    typeof import('@/backend/orchestration/linear-config.helper')
  >('@/backend/orchestration/linear-config.helper');
  const linearLookup = vi.spyOn(linearContext, 'getWorkspaceLinearContext').mockResolvedValue({
    apiKey: 'fixture-only',
    linearIssueId: 'fixture-issue',
  });
  const dispatch = vi.spyOn(h.session.sessionDispatchService, 'tryDispatchNextMessage');
  const startup = vi.spyOn(h.session.sessionLifecycleService, 'startSession');
  const extra = await h.session.sessionDataService.createAgentSession({
    workspaceId: h.claim.reservedWorkspaceId,
    workflow: 'followup',
    provider: 'CLAUDE',
    model: 'sonnet',
  });
  const result = await init(input());
  expect(result).toMatchObject({
    status: 'READY',
    workspaceId: h.claim.reservedWorkspaceId,
    sessionId: h.attempt.sessionId,
  });
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'READY', worktreePath });
  expect(h.session.sessionDomainService.getQueueLength(h.attempt.sessionId)).toBe(0);
  expect(h.session.sessionDomainService.getQueueLength(extra.id)).toBe(0);
  expect(startup).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(linearLookup).not.toHaveBeenCalled();
  expect(await db.prisma.terminalSession.count()).toBe(0);
});
it('rejects malformed factory config rather than publishing READY', async () => {
  await writeFile(join(worktreePath, 'factory-factory.json'), '{broken');
  expect(await init(input())).toMatchObject({ status: 'FAILED', cleanup: 'CONFIRMED' });
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'FAILED' });
});
it('drains late Git creation after abort without registering its path or publishing READY', async () => {
  const creating = boundary();
  vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(async () => {
    await creating.wait();
    return { worktreePath, branchName: 'event-test' };
  });
  const removed = vi.mocked(h.workspace.gitOpsService.removeWorktree);
  const cancellation = new AbortController();
  let done = false;
  const task = init(input(cancellation.signal)).then((result) => {
    done = true;
    return result;
  });
  await creating.entered;
  cancellation.abort();
  await nextTurn();
  expect(done).toBe(false);
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'PROVISIONING', worktreePath: null });
  creating.release();
  expect(await task).toMatchObject({ status: 'ABORTED', cleanup: 'CONFIRMED' });
  expect(removed).toHaveBeenCalledWith(worktreePath, expect.any(Object));
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'FAILED', worktreePath: null });
});
it('fences the no-script READY transaction if the claim changes at beforeReady', async () => {
  const result = await init({
    ...input(),
    beforeReady: async () => {
      await db.prisma.agentRun.update({
        where: { id: h.claim.runId },
        data: { workerGeneration: { increment: 1 } },
      });
    },
  });
  expect(result).toMatchObject({ status: 'STALE' });
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'PROVISIONING' });
});
it('keeps ordinary nonzero setup warnings and successful startup work', async () => {
  await writeFile(
    join(worktreePath, 'factory-factory.json'),
    JSON.stringify({ scripts: { setup: 'printf setup; exit 7' } })
  );
  await db.prisma.project.update({
    where: { id: h.workspaceSource.projectId },
    data: { startupScriptCommand: 'printf startup' },
  });
  expect(await init(input())).toMatchObject({ status: 'READY' });
  expect(
    await h.workspace.workspaceDataService.findInitStatus(h.claim.reservedWorkspaceId)
  ).toMatchObject({
    status: 'READY',
    initOutput: expect.stringContaining('setupstartup'),
    initErrorMessage: expect.any(String),
  });
});
it.each(['ARCHIVED', 'DELETED'] as const)(
  'does not resurrect a workspace %s at the READY publication boundary',
  async (state) => {
    const result = await init({
      ...input(),
      beforeReady: async () => {
        if (state === 'DELETED') {
          await db.prisma.workspace.delete({ where: { id: h.claim.reservedWorkspaceId } });
        } else {
          await db.prisma.workspace.update({
            where: { id: h.claim.reservedWorkspaceId },
            data: { status: state },
          });
        }
      },
    });
    expect(result).toMatchObject({ status: 'STALE' });
    const row = await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId);
    if (state === 'DELETED') {
      expect(row).toBeNull();
    } else {
      expect(row).toMatchObject({ status: 'ARCHIVED' });
    }
  }
);
it('serializes duplicate event initialization through the legacy workspace tail', async () => {
  const creating = boundary();
  vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(async () => {
    await creating.wait();
    return { worktreePath, branchName: 'event-test' };
  });
  const first = init(input());
  await creating.entered;
  const second = init(input());
  creating.release();
  expect((await Promise.all([first, second])).map((result) => result.status)).toEqual([
    'READY',
    'READY',
  ]);
  expect(h.workspace.gitOpsService.createWorktree).toHaveBeenCalledOnce();
});
it.each(['current', 'expired'] as const)(
  'drains uncancellable Git at the deadline and respects the %s lease during cleanup',
  async (lease) => {
    if (lease === 'current') {
      await db.prisma.agentRun.update({
        where: { id: h.claim.runId },
        data: { leaseExpiresAt: new Date(Date.now() + 20 * 60 * 1000) },
      });
    }
    const creating = boundary();
    vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(async () => {
      await creating.wait();
      return { worktreePath, branchName: 'event-test' };
    });
    vi.useFakeTimers();
    let done = false;
    const task = init(input()).then((result) => {
      done = true;
      return result;
    });
    await creating.entered;
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(done).toBe(false);
    creating.release();
    expect(await task).toMatchObject(
      lease === 'current'
        ? { status: 'TIMED_OUT', cleanup: 'CONFIRMED' }
        : { status: 'STALE', cleanup: 'UNKNOWN' }
    );
    expect(h.workspace.gitOpsService.removeWorktree).toHaveBeenCalledTimes(
      lease === 'current' ? 1 : 0
    );
    expect(
      await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
    ).toMatchObject({ status: lease === 'current' ? 'FAILED' : 'PROVISIONING' });
  }
);
it('retains UNKNOWN cleanup in a failed script result without publishing READY', async () => {
  const script = await vi.importActual<typeof import('@/backend/services/run-script')>(
    '@/backend/services/run-script'
  );
  await writeFile(
    join(worktreePath, 'factory-factory.json'),
    JSON.stringify({ scripts: { setup: 'task' } })
  );
  const called = vi
    .spyOn(script.startupScriptService, 'runEventStartupScript')
    .mockRejectedValue(new script.EventSetupError('TIMED_OUT', 'UNKNOWN', 'Cleanup unconfirmed'));
  expect(await init(input())).toMatchObject({ status: 'TIMED_OUT', cleanup: 'UNKNOWN' });
  expect(called).toHaveBeenCalledOnce();
  expect(await h.read()).toMatchObject({ state: 'PENDING' });
  expect(await db.prisma.agentRun.findUnique({ where: { id: h.claim.runId } })).toMatchObject({
    status: 'RUNNING',
  });
});
it('rejects local task invalidation before READY without changing the superseded workspace status', async () => {
  let current = true;
  const result = await init({
    ...input(),
    assertCurrent: () => {
      if (!current) {
        throw new Error('Task superseded');
      }
    },
    beforeReady: () => {
      current = false;
      return Promise.resolve();
    },
  });
  expect(result).toMatchObject({ status: 'STALE' });
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'PROVISIONING' });
});
it.skipIf(process.platform === 'win32')(
  'aborts an actually spawned setup group before READY and drains its output',
  async () => {
    await writeFile(
      join(worktreePath, 'factory-factory.json'),
      JSON.stringify({ scripts: { setup: 'printf script-started; exec sleep 30' } })
    );
    const outputPersisted = deferred();
    const owner = h.workspace.eventWorkspaceInitService;
    const appendOutput = owner.appendOutput;
    vi.spyOn(owner, 'appendOutput').mockImplementation(async (...args) => {
      await appendOutput(...args);
      outputPersisted.resolve();
    });
    const cancel = new AbortController();
    const task = init(input(cancel.signal));
    try {
      await waitForLaunchEvent(outputPersisted.promise, 'setup output to be persisted', task);
      const status = await h.workspace.workspaceDataService.findInitStatus(
        h.claim.reservedWorkspaceId
      );
      const workspace = await h.workspace.workspaceDataService.findById(
        h.claim.reservedWorkspaceId
      );
      expect(status?.initOutput).toContain('script-started');
      expect(workspace?.initScriptPid).toBeGreaterThan(1);
      cancel.abort();
      expect(await task).toMatchObject({ status: 'ABORTED', cleanup: 'CONFIRMED' });
      expect(
        await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
      ).toMatchObject({ status: 'FAILED', initScriptPid: null });
    } finally {
      cancel.abort();
      await task;
    }
  }
);
it('retains unproven physical effects when Git rejects without a creation receipt', async () => {
  const creating = boundary();
  vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(async () => {
    await writeFile(join(worktreePath, 'partial-checkout'), 'unproven physical work');
    await creating.wait();
    throw new Error('Git failed after partial worktree creation');
  });
  let done = false;
  const task = init(input()).then((result) => {
    done = true;
    return result;
  });
  try {
    await creating.entered;
    await nextTurn();
    expect(done).toBe(false);
    creating.release();
    expect(await task).toMatchObject({ status: 'FAILED', cleanup: 'UNKNOWN' });
    expect(h.workspace.gitOpsService.removeWorktree).not.toHaveBeenCalled();
    expect(await readFile(join(worktreePath, 'partial-checkout'), 'utf8')).toBe(
      'unproven physical work'
    );
  } finally {
    creating.release();
    await task;
  }
});
it.each(['durable', 'caller'] as const)(
  'retains a competing path if %s ownership changes while Git creation is pending',
  async (kind) => {
    const creating = boundary();
    vi.mocked(h.workspace.gitOpsService.createWorktree).mockImplementation(async () => {
      await creating.wait();
      throw new Error('Old Git creation failed');
    });
    let owned = true;
    const task = init({
      ...input(),
      assertCurrent: () => {
        if (!owned) {
          throw new Error('Task superseded');
        }
      },
    });
    try {
      await creating.entered;
      if (kind === 'durable') {
        await db.prisma.agentRun.update({
          where: { id: h.claim.runId },
          data: { workerGeneration: { increment: 1 } },
        });
      } else {
        owned = false;
      }
      await writeFile(join(worktreePath, 'competing-owner'), 'retain');
      creating.release();
      expect(await task).toMatchObject({ status: 'STALE', cleanup: 'UNKNOWN' });
      expect(h.workspace.gitOpsService.removeWorktree).not.toHaveBeenCalled();
      expect(await readFile(join(worktreePath, 'competing-owner'), 'utf8')).toBe('retain');
      expect(
        await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
      ).toMatchObject({ status: 'PROVISIONING', worktreePath: null });
    } finally {
      creating.release();
      await task;
    }
  }
);

it('preserves a retained worktree when strict configuration fails', async () => {
  await db.prisma.workspace.update({
    where: { id: h.claim.reservedWorkspaceId },
    data: { worktreePath },
  });
  await writeFile(join(worktreePath, 'factory-factory.json'), '{broken');
  expect(await init(input())).toMatchObject({ status: 'FAILED' });
  expect(h.workspace.gitOpsService.prepareWorktreeCreation).not.toHaveBeenCalled();
  expect(h.workspace.gitOpsService.createWorktree).not.toHaveBeenCalled();
  expect(h.workspace.gitOpsService.removeWorktree).not.toHaveBeenCalled();
  expect(await readFile(join(worktreePath, 'factory-factory.json'), 'utf8')).toBe('{broken');
});
it('never creates or removes a candidate rejected by the Git owner as preexisting', async () => {
  vi.mocked(h.workspace.gitOpsService.prepareWorktreeCreation).mockRejectedValue(
    new Error('Preexisting worktree')
  );
  expect(await init(input())).toMatchObject({ status: 'FAILED' });
  expect(h.workspace.gitOpsService.createWorktree).not.toHaveBeenCalled();
  expect(h.workspace.gitOpsService.removeWorktree).not.toHaveBeenCalled();
});

it('returns STALE when confirmed abort cleanup reaches the durable PID-clear fence', async () => {
  await writeFile(
    join(worktreePath, 'factory-factory.json'),
    JSON.stringify({ scripts: { setup: 'controlled-script' } })
  );
  const child = Object.assign(new EventEmitter(), {
    pid: 12_345,
    exitCode: null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  scriptProcess.spawn.mockReturnValue(unsafeCoerce<ChildProcess>(child));
  const cleanup = boundary();
  const groups = await vi.importActual<typeof import('@/backend/lib/owned-process-group')>(
    '@/backend/lib/owned-process-group'
  );
  const stop = vi.spyOn(groups, 'stopOwnedProcessGroup').mockImplementation(async () => {
    await cleanup.wait();
    return 'LOCAL_RUNTIME_GROUP_STOPPED';
  });
  const signals = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw new Error('No host signals');
  });
  const owner = h.workspace.eventWorkspaceInitService;
  const writePid = owner.scriptPid;
  const pidPersisted = deferred();
  const pidWrites = vi.spyOn(owner, 'scriptPid').mockImplementation(async (...args) => {
    if (args[2]) {
      await db.prisma.agentRun.update({
        where: { id: h.claim.runId },
        data: { workerGeneration: { increment: 1 } },
      });
    }
    await writePid(...args);
    if (!args[2]) {
      pidPersisted.resolve();
    }
  });
  const publication = vi.spyOn(owner, 'finish');
  const cancellation = new AbortController();
  const task = init(input(cancellation.signal));
  const workspace = () => h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId);
  try {
    await pidPersisted.promise;
    expect(await workspace()).toMatchObject({ status: 'PROVISIONING', initScriptPid: 12_345 });
    cancellation.abort();
    await cleanup.entered;
    expect(pidWrites.mock.calls.filter((args) => args[2])).toHaveLength(0);
    cleanup.release();
    expect(await task).toMatchObject({ status: 'STALE', cleanup: 'CONFIRMED' });
    expect(pidWrites.mock.calls.filter((args) => args[2])).toHaveLength(1);
    expect(stop).toHaveBeenCalledOnce();
    expect(await workspace()).toMatchObject({
      status: 'PROVISIONING',
      initScriptPid: 12_345,
      initCompletedAt: null,
    });
    expect(publication).not.toHaveBeenCalled();
    expect(signals).not.toHaveBeenCalled();
  } finally {
    cancellation.abort();
    cleanup.release();
    await task;
  }
});

it('preserves STALE when the durable fence changes at READY PID-clearing publication', async () => {
  await writeFile(
    join(worktreePath, 'factory-factory.json'),
    JSON.stringify({ scripts: { setup: 'printf cleanup-boundary' } })
  );
  const owner = h.workspace.eventWorkspaceInitService;
  const finish = owner.finish;
  const cleanup = vi.spyOn(owner, 'finish').mockImplementation(async (...args) => {
    if (args[1] === 'READY') {
      await db.prisma.agentRun.update({
        where: { id: h.claim.runId },
        data: { workerGeneration: { increment: 1 } },
      });
    }
    return finish(...args);
  });
  expect(await init(input())).toMatchObject({ status: 'STALE' });
  expect(cleanup.mock.calls.some((args) => args[1] === 'READY')).toBe(true);
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'PROVISIONING' });
});
it('invalidates READY with the same missing path without recreating the retained workspace', async () => {
  expect(await init(input())).toMatchObject({ status: 'READY' });
  await rm(worktreePath, { recursive: true });
  expect(await init(input())).toMatchObject({ status: 'FAILED' });
  expect(
    await h.workspace.workspaceDataService.findById(h.claim.reservedWorkspaceId)
  ).toMatchObject({ status: 'FAILED', worktreePath });
  expect(h.workspace.gitOpsService.createWorktree).toHaveBeenCalledOnce();
});
it('retains a marked Unicode-safe bounded output tail inside the event owner transaction', async () => {
  const owner = h.workspace.eventWorkspaceInitService;
  await owner.start(h.claim);
  await owner.appendOutput(h.claim, `${'😀'.repeat(25_600)}x`);
  const row = await h.workspace.workspaceDataService.findInitStatus(h.claim.reservedWorkspaceId);
  expect(row?.initOutput?.startsWith('[...truncated...]\n')).toBe(true);
  expect(Buffer.from(row?.initOutput ?? '').toString('utf8')).toBe(row?.initOutput);
  expect(row?.initOutput?.length).toBeLessThanOrEqual(50 * 1024);
  expect(row?.initOutput?.endsWith('😀x')).toBe(true);
});

it.each(['absent', 'inspection-failed'] as const)(
  'requires positive Git-owner absence proof after rejected creation: %s',
  async (proof) => {
    const inspection = boundary();
    await rm(worktreePath, { recursive: true });
    vi.mocked(h.workspace.gitOpsService.createWorktree).mockRejectedValue(
      new Error('Git creation failed')
    );
    const checked = vi
      .spyOn(h.workspace.gitOpsService, 'confirmWorktreeAbsent')
      .mockImplementation(async () => {
        await inspection.wait();
        if (proof === 'inspection-failed') {
          throw new Error('Registration inspection unavailable');
        }
        return true;
      });
    let done = false;
    const task = init(input()).then((result) => {
      done = true;
      return result;
    });
    try {
      await inspection.entered;
      await nextTurn();
      expect(done).toBe(false);
      inspection.release();
      expect(await task).toMatchObject({
        status: 'FAILED',
        cleanup: proof === 'absent' ? 'CONFIRMED' : 'UNKNOWN',
      });
      expect(checked).toHaveBeenCalledWith(
        worktreePath,
        expect.any(Object),
        await realpath(db.tempDir)
      );
      expect(h.workspace.gitOpsService.removeWorktree).not.toHaveBeenCalled();
    } finally {
      inspection.release();
      await task;
    }
  }
);
