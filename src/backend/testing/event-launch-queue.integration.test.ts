// The shared provisioning queue as seen by event launches; fixture as in event-launch.integration.test.ts.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const scriptProcess = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: scriptProcess.spawn,
}));
import {
  createEventDeliveryFixture,
  releaseEventBoundaries,
} from '@/backend/orchestration/testing/event-delivery.test-support';
import {
  eventProviderCollection,
  fakeEventProvider,
} from '@/backend/orchestration/testing/event-provider.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let h: Awaited<ReturnType<typeof createEventDeliveryFixture>>;
let providerCollection: ReturnType<typeof eventProviderCollection>;
let providers: ReturnType<typeof eventProviderCollection>['providers'];
const tasks: Promise<unknown>[] = [];
beforeEach(async () => {
  db = await createIntegrationDatabase();
  providerCollection = eventProviderCollection();
  providers = providerCollection.providers;
  scriptProcess.spawn.mockReset();
  const nativeProcess =
    await vi.importActual<typeof import('node:child_process')>('node:child_process');
  scriptProcess.spawn.mockImplementation(nativeProcess.spawn);
  tasks.length = 0;
  h = await createEventDeliveryFixture(db, 'CLAUDE', false, true);
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw new Error('No host signals');
  });
  const factory = await vi.importActual<
    typeof import('@/backend/services/session/service/acp/acp-client-factory')
  >('@/backend/services/session/service/acp/acp-client-factory');
  const { AcpNativeSessionTracker } = await vi.importActual<
    typeof import('@/backend/services/session/service/acp/acp-native-session-tracker')
  >('@/backend/services/session/service/acp/acp-native-session-tracker');
  vi.spyOn(factory.AcpClientFactory.prototype, 'createClient').mockImplementation(
    async ({ options }) => {
      const run = await db.prisma.agentRun.findUniqueOrThrow({
        where: { reservedSessionId: options.sessionId },
      });
      expect(run.workspaceId).toBe(run.reservedWorkspaceId);
      expect(
        await db.prisma.workspace.findUnique({ where: { id: run.workspaceId! } })
      ).toMatchObject({ status: 'READY' });
      const provider = fakeEventProvider(
        h.session.AcpProcessHandle,
        options,
        async () => {
          expect(
            await db.prisma.agentInitialDelivery.findUnique({ where: { runId: run.id } })
          ).toMatchObject({ state: 'SENDING' });
        },
        new AcpNativeSessionTracker()
      );
      providerCollection.add(provider);
      return provider.handle;
    }
  );
  vi.spyOn(h.workspace.gitOpsService, 'prepareWorktreeCreation').mockImplementation(
    async (project, name) => ({
      worktreePath: join(project.worktreeBasePath, name),
      canonicalBasePath: project.worktreeBasePath,
    })
  );
  vi.spyOn(h.workspace.gitOpsService, 'ensureBaseBranchExists').mockResolvedValue();
  vi.spyOn(h.workspace.gitOpsService, 'createWorktree').mockImplementation(
    async (project, name) => {
      const run = await db.prisma.agentRun.findUniqueOrThrow({
        where: { reservedWorkspaceId: name.replace('workspace-', '') },
      });
      expect(run.workspaceId).toBe(run.reservedWorkspaceId);
      const worktreePath = join(project.worktreeBasePath, name);
      await mkdir(worktreePath, { recursive: true });
      return { worktreePath, branchName: 'event-test' };
    }
  );
  const github = await vi.importActual<typeof import('@/backend/services/github')>(
    '@/backend/services/github'
  );
  vi.spyOn(github.githubCLIService, 'getAuthenticatedUsername').mockResolvedValue('fixture');
}, 30_000);
afterEach(async () => {
  try {
    releaseEventBoundaries();
    for (const provider of providers) {
      provider.response.resolve({ stopReason: 'end_turn' });
    }
    await Promise.allSettled(tasks);
    await h?.session.acpRuntimeManager.stopAllClients(10).catch(() => undefined);
    h?.session.sessionPromptTurnCompletionService.clearAll();
    h?.session.sessionDomainService.clearAllSessions();
    expect(process.kill).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await destroyIntegrationDatabase(db);
  }
});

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
