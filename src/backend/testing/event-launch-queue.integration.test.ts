import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventLaunchFixture } from '@/test-utils/event-run.test-support';

let fixture: EventLaunchFixture;
let db: EventLaunchFixture['db'];
let h: EventLaunchFixture['delivery'];
let providerCollection: EventLaunchFixture['providerCollection'];
let tasks: EventLaunchFixture['tasks'];
beforeEach(async () => {
  fixture = new EventLaunchFixture();
  await fixture.setup();
  ({ db, delivery: h, providerCollection, tasks } = fixture);
}, 30_000);
afterEach(() => fixture.teardown());

it('waits for the provisioning slot before recording the setup deadline', async () => {
  const { isWorkspaceInitializationPending, workspaceInitQueue } = await vi.importActual<
    typeof import('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator')
  >('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator');
  const { launchEventRun } = await vi.importActual<
    typeof import('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator')
  >('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator');
  const preparation = h.owner.eventRunLaunch.preparation.bind(h.owner.eventRunLaunch);
  const setupRecordedAt: number[] = [];
  vi.spyOn(h.owner.eventRunLaunch, 'preparation').mockImplementation((claim, state) => {
    if (state === 'SETUP') {
      setupRecordedAt.push(Date.now());
    }
    return preparation(claim, state);
  });
  const holder = await workspaceInitQueue.acquire({
    workspaceId: 'child-setting-up',
    priority: 'background',
  });
  let releasedAt: number;
  let task: Promise<unknown>;
  try {
    task = launchEventRun(h.claim, new AbortController().signal);
    tasks.push(task);
    void task.catch(() => undefined);
    await vi.waitFor(() =>
      expect(workspaceInitQueue.snapshot().waiting).toEqual([
        { workspaceId: h.claim.reservedWorkspaceId, priority: 'background' },
      ])
    );
    expect(setupRecordedAt).toEqual([]);
    expect(h.workspace.gitOpsService.createWorktree).not.toHaveBeenCalled();
    // It waits inside its workspace's tail (tail, then slot, like every other
    // initializer), so reconciliation sees it pending and queues nothing behind it.
    expect(isWorkspaceInitializationPending(h.claim.reservedWorkspaceId)).toBe(true);
  } finally {
    // A failed assertion must not leak the held slot into later tests.
    releasedAt = Date.now();
    holder.release();
  }
  await providerCollection.waitForProviders(1, task);
  expect(setupRecordedAt).toHaveLength(1);
  expect(setupRecordedAt[0]).toBeGreaterThanOrEqual(releasedAt);
  // The slot is free again before the initial prompt is answered.
  expect(workspaceInitQueue.snapshot()).toEqual({ active: [], waiting: [] });
});

it('leaves the queue with confirmed cleanup when aborted while waiting for a slot', async () => {
  const { workspaceInitQueue } = await vi.importActual<
    typeof import('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator')
  >('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator');
  const { launchEventRun } = await vi.importActual<
    typeof import('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator')
  >('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator');
  const dispose = vi.spyOn(h.owner.eventRunLaunch, 'dispose');
  const holder = await workspaceInitQueue.acquire({
    workspaceId: 'child-setting-up',
    priority: 'background',
  });
  try {
    const cancellation = new AbortController();
    const task = launchEventRun(h.claim, cancellation.signal);
    tasks.push(task);
    await vi.waitFor(() => expect(workspaceInitQueue.snapshot().waiting).toHaveLength(1));

    cancellation.abort();
    await task;

    expect(workspaceInitQueue.snapshot()).toEqual({ active: ['child-setting-up'], waiting: [] });
    expect(dispose).toHaveBeenCalledWith(
      h.claim,
      expect.objectContaining({ kind: 'SHUTDOWN', cleanup: 'CONFIRMED' }),
      expect.any(Function)
    );
    expect(h.workspace.gitOpsService.createWorktree).not.toHaveBeenCalled();
    expect(await db.prisma.agentRun.findUnique({ where: { id: h.claim.runId } })).toMatchObject({
      launchPreparation: { state: 'SAFE' },
    });
  } finally {
    holder.release();
  }
});

it('leaves the queue when it loses ownership while waiting, without an abort', async () => {
  const { workspaceInitQueue } = await vi.importActual<
    typeof import('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator')
  >('@/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator');
  const { launchEventRun } = await vi.importActual<
    typeof import('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator')
  >('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator');
  const holder = await workspaceInitQueue.acquire({
    workspaceId: 'child-setting-up',
    priority: 'background',
  });
  try {
    let owned = true;
    const task = launchEventRun(h.claim, new AbortController().signal, () => {
      if (!owned) {
        throw new Error('Event local ownership expired');
      }
    });
    tasks.push(task);
    // Attached at once: the launch rejects while the test is still waiting below.
    const rejected = expect(task).rejects.toThrow('Event local ownership expired');
    await vi.waitFor(() => expect(workspaceInitQueue.snapshot().waiting).toHaveLength(1));

    owned = false;
    await vi.waitFor(() => expect(workspaceInitQueue.snapshot().waiting).toEqual([]), {
      timeout: 5000,
    });
    await rejected;
    expect(h.workspace.gitOpsService.createWorktree).not.toHaveBeenCalled();
  } finally {
    holder.release();
  }
});
