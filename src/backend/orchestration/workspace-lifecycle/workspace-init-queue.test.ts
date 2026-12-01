import './workspace-init.test-harness';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configService } from '@/backend/services/config.service';
import { sessionDataService, sessionDispatchService } from '@/backend/services/session';
import { gitOpsService, workspaceStateMachine } from '@/backend/services/workspace';
import { SessionStatus } from '@/shared/core';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import {
  clearWorkspaceInitOrchestratorStateForTests,
  enqueueWorkspaceInitializationTask,
  initializeWorkspaceWorktree,
  getWorkspaceInitQueuePosition,
  isWorkspaceInitializationPending,
  workspaceInitQueue,
} from './workspace-init.orchestrator';
import { setupHappyPath } from './workspace-init.test-harness';
import { fireLifecycleNotification } from './workspace-lifecycle-notification';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function provisionedIds(): string[] {
  return vi.mocked(workspaceStateMachine.startProvisioning).mock.calls.map(([id]) => id);
}

/** Holds the first worktree creation until the returned resolver runs. */
function holdFirstWorktree() {
  const gate = deferred<void>();
  const created = { worktreePath: '/worktrees/workspace-held', branchName: 'user/held' };
  vi.mocked(gitOpsService.createWorktree).mockImplementationOnce(async () => {
    await gate.promise;
    return created;
  });
  return gate;
}

describe('workspace initialization queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWorkspaceInitOrchestratorStateForTests();
    setupHappyPath();
  });

  it('provisions one workspace at a time and keeps the next one NEW until the slot frees', async () => {
    const gate = holdFirstWorktree();
    const first = initializeWorkspaceWorktree('ws-a');
    const second = initializeWorkspaceWorktree('ws-b');
    await flush();

    expect(provisionedIds()).toEqual(['ws-a']);
    expect(workspaceInitQueue.snapshot()).toEqual({
      active: ['ws-a'],
      waiting: [{ workspaceId: 'ws-b', priority: 'background' }],
    });
    expect(isWorkspaceInitializationPending('ws-b')).toBe(true);

    gate.resolve();
    await Promise.all([first, second]);

    expect(provisionedIds()).toEqual(['ws-a', 'ws-b']);
    expect(workspaceInitQueue.snapshot()).toEqual({ active: [], waiting: [] });
    expect(isWorkspaceInitializationPending('ws-b')).toBe(false);
  });

  it('frees the slot when an initialization fails', async () => {
    vi.mocked(gitOpsService.createWorktree).mockRejectedValueOnce(
      new Error('could not lock config file')
    );

    await Promise.all([initializeWorkspaceWorktree('ws-a'), initializeWorkspaceWorktree('ws-b')]);

    expect(workspaceStateMachine.markFailed).toHaveBeenCalledWith(
      'ws-a',
      'could not lock config file'
    );
    expect(provisionedIds()).toEqual(['ws-a', 'ws-b']);
    expect(workspaceStateMachine.markReady).toHaveBeenCalledWith('ws-b');
    expect(workspaceInitQueue.snapshot()).toEqual({ active: [], waiting: [] });
  });

  it('releases the slot after the agent starts and before the first message is dispatched', async () => {
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
    const activeAtDispatch: string[][] = [];
    vi.mocked(sessionDispatchService.tryDispatchNextMessage).mockImplementation(() => {
      activeAtDispatch.push(workspaceInitQueue.snapshot().active);
      return Promise.resolve();
    });

    await initializeWorkspaceWorktree('ws-a');

    expect(activeAtDispatch.length).toBeGreaterThan(0);
    expect(activeAtDispatch.every((active) => active.length === 0)).toBe(true);
  });

  it('lets a person-started initialization go before queued background ones', async () => {
    const gate = holdFirstWorktree();
    const running = initializeWorkspaceWorktree('ws-running');
    const child = initializeWorkspaceWorktree('ws-child');
    const manual = initializeWorkspaceWorktree('ws-manual', { priority: 'interactive' });
    await flush();

    gate.resolve();
    await Promise.all([running, child, manual]);

    expect(provisionedIds()).toEqual(['ws-running', 'ws-manual', 'ws-child']);
  });

  it('does nothing for a workspace that left NEW while it waited', async () => {
    const gate = holdFirstWorktree();
    const first = initializeWorkspaceWorktree('ws-a');
    const archived = initializeWorkspaceWorktree('ws-archived');
    await flush();
    vi.mocked(workspaceStateMachine.startProvisioning).mockRejectedValueOnce(
      new Error('Cannot start provisioning from status: ARCHIVED')
    );

    gate.resolve();
    await Promise.all([first, archived]);

    expect(gitOpsService.createWorktree).toHaveBeenCalledTimes(1);
    expect(workspaceStateMachine.markFailed).not.toHaveBeenCalled();
    expect(workspaceInitQueue.snapshot()).toEqual({ active: [], waiting: [] });
  });

  it('notifies the parent once when a workspace fails to set up', async () => {
    vi.mocked(gitOpsService.createWorktree).mockRejectedValueOnce(new Error('git failed'));

    await initializeWorkspaceWorktree('ws-child');
    await flush();

    expect(fireLifecycleNotification).toHaveBeenCalledOnce();
    expect(fireLifecycleNotification).toHaveBeenCalledWith(
      'ws-child',
      expect.stringContaining('git failed'),
      'BLOCKER'
    );
  });

  it('keeps the workspace FAILED when the parent notification fails', async () => {
    vi.mocked(gitOpsService.createWorktree).mockRejectedValueOnce(new Error('git failed'));
    vi.mocked(fireLifecycleNotification).mockRejectedValueOnce(new Error('parent gone'));

    await expect(initializeWorkspaceWorktree('ws-child')).resolves.toBeUndefined();
    await flush();

    expect(workspaceStateMachine.markFailed).toHaveBeenCalledWith('ws-child', 'git failed');
  });

  it('sends no parent notification when the failure could not be recorded', async () => {
    vi.mocked(gitOpsService.createWorktree).mockRejectedValueOnce(new Error('git failed'));
    vi.mocked(workspaceStateMachine.markFailed).mockRejectedValueOnce(new Error('deleted'));

    await initializeWorkspaceWorktree('ws-deleted');
    await flush();

    expect(fireLifecycleNotification).not.toHaveBeenCalled();
  });

  it('runs a queued task without a slot of its own while setup holds the slot', async () => {
    const gate = holdFirstWorktree();
    const running = initializeWorkspaceWorktree('ws-a');
    await flush();

    const order: string[] = [];
    await enqueueWorkspaceInitializationTask('ws-recover', () => {
      order.push('recover');
      return Promise.resolve();
    });
    expect(order).toEqual(['recover']);

    gate.resolve();
    await running;
  });

  it('reports a position for a queued launch before it asks for a slot', async () => {
    const gate = holdFirstWorktree();
    const running = initializeWorkspaceWorktree('ws-a');
    await flush();

    const queued = initializeWorkspaceWorktree('ws-b');
    // Synchronously after the launch: queued in its tail, not yet in the pool.
    expect(workspaceInitQueue.snapshot().waiting).toEqual([]);
    expect(getWorkspaceInitQueuePosition('ws-b')).toBe(0);
    await flush();
    expect(getWorkspaceInitQueuePosition('ws-b')).toBe(0);
    expect(getWorkspaceInitQueuePosition('ws-a')).toBeNull();

    gate.resolve();
    await Promise.all([running, queued]);
    expect(getWorkspaceInitQueuePosition('ws-b')).toBeNull();
  });

  it('reports no position for a workspace still dispatching after its slot is released', async () => {
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockImplementation((workspaceId) =>
      Promise.resolve([
        unsafeCoerce({
          id: `session-${workspaceId}`,
          status: SessionStatus.IDLE,
          model: 'claude-sonnet',
        }),
      ])
    );
    const turn = deferred<void>();
    vi.mocked(sessionDispatchService.tryDispatchNextMessage).mockImplementation((sessionId) =>
      sessionId === 'session-ws-dispatching' ? turn.promise : Promise.resolve()
    );

    const dispatching = initializeWorkspaceWorktree('ws-dispatching');
    await vi.waitFor(() =>
      expect(sessionDispatchService.tryDispatchNextMessage).toHaveBeenCalledWith(
        'session-ws-dispatching'
      )
    );
    const holder = await workspaceInitQueue.acquire({
      workspaceId: 'ws-other',
      priority: 'background',
    });

    expect(isWorkspaceInitializationPending('ws-dispatching')).toBe(true);
    expect(getWorkspaceInitQueuePosition('ws-dispatching')).toBeNull();

    holder.release();
    turn.resolve();
    await dispatching;
  });

  it('places a queued interactive launch at the end of the interactive line', async () => {
    const gate = holdFirstWorktree();
    const running = initializeWorkspaceWorktree('ws-running');
    const child = initializeWorkspaceWorktree('ws-child');
    await flush();

    const manual = initializeWorkspaceWorktree('ws-manual', { priority: 'interactive' });
    // Queued in its tail, not yet asking: it will go before the waiting child.
    expect(getWorkspaceInitQueuePosition('ws-manual')).toBe(0);
    expect(getWorkspaceInitQueuePosition('ws-child')).toBe(0);
    await flush();
    expect(getWorkspaceInitQueuePosition('ws-child')).toBe(1);

    gate.resolve();
    await Promise.all([running, child, manual]);
  });

  it('reports a retry behind its own running attempt as waiting even with a free slot', async () => {
    const previous = process.env.WORKSPACE_INIT_CONCURRENCY;
    process.env.WORKSPACE_INIT_CONCURRENCY = '2';
    configService.reload();
    try {
      const gate = holdFirstWorktree();
      const first = initializeWorkspaceWorktree('ws-a');
      await flush();
      const retry = initializeWorkspaceWorktree('ws-a');
      await flush();

      expect(workspaceInitQueue.snapshot()).toEqual({ active: ['ws-a'], waiting: [] });
      expect(getWorkspaceInitQueuePosition('ws-a')).toBe(0);

      gate.resolve();
      await Promise.all([first, retry]);
    } finally {
      if (previous === undefined) {
        Reflect.deleteProperty(process.env, 'WORKSPACE_INIT_CONCURRENCY');
      } else {
        process.env.WORKSPACE_INIT_CONCURRENCY = previous;
      }
      configService.reload();
    }
  });
});
