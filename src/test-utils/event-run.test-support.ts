import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import {
  createEventDeliveryFixture,
  releaseEventBoundaries,
  waitForEventFixture,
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

type Delivery = Awaited<ReturnType<typeof createEventDeliveryFixture>>;

async function mockProcessCreation() {
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw new Error('No host signals');
  });
  const factory = await vi.importActual<
    typeof import('@/backend/services/session/service/acp/acp-client-factory')
  >('@/backend/services/session/service/acp/acp-client-factory');
  const { AcpNativeSessionTracker } = await vi.importActual<
    typeof import('@/backend/services/session/service/acp/acp-native-session-tracker')
  >('@/backend/services/session/service/acp/acp-native-session-tracker');
  return { factory, AcpNativeSessionTracker };
}

async function mockWorktrees(
  delivery: Delivery,
  checkReservation?: (name: string) => Promise<void>
) {
  vi.spyOn(delivery.workspace.gitOpsService, 'prepareWorktreeCreation').mockImplementation(
    async (project, name) => ({
      worktreePath: join(project.worktreeBasePath, name),
      canonicalBasePath: project.worktreeBasePath,
    })
  );
  vi.spyOn(delivery.workspace.gitOpsService, 'ensureBaseBranchExists').mockResolvedValue();
  vi.spyOn(delivery.workspace.gitOpsService, 'createWorktree').mockImplementation(
    async (project, name) => {
      await checkReservation?.(name);
      const worktreePath = join(project.worktreeBasePath, name);
      await mkdir(worktreePath, { recursive: true });
      return { worktreePath, branchName: 'event-test' };
    }
  );
  const github = await vi.importActual<typeof import('@/backend/services/github')>(
    '@/backend/services/github'
  );
  vi.spyOn(github.githubCLIService, 'getAuthenticatedUsername').mockResolvedValue('fixture');
}

async function stopRuntime(delivery: Delivery) {
  await delivery?.session.acpRuntimeManager.stopAllClients(10).catch(() => undefined);
  delivery?.session.sessionPromptTurnCompletionService.clearAll();
  delivery?.session.sessionDomainService.clearAllSessions();
  expect(process.kill).not.toHaveBeenCalled();
}

export class EventLaunchFixture {
  db!: IntegrationDatabase;
  delivery!: Delivery;
  readonly providerCollection = eventProviderCollection();
  readonly tasks: Promise<unknown>[] = [];
  get providers() {
    return this.providerCollection.providers;
  }
  getProvider(sessionId: string) {
    return this.providers.findLast((provider) => provider.options.sessionId === sessionId);
  }

  async setup() {
    this.db = await createIntegrationDatabase();
    this.delivery = await createEventDeliveryFixture(this.db, 'CLAUDE', false, true);
    const { factory, AcpNativeSessionTracker } = await mockProcessCreation();
    vi.spyOn(factory.AcpClientFactory.prototype, 'createClient').mockImplementation(
      async ({ options }) => {
        const run = await this.db.prisma.agentRun.findUniqueOrThrow({
          where: { reservedSessionId: options.sessionId },
        });
        expect(run.workspaceId).toBe(run.reservedWorkspaceId);
        if (!run.workspaceId) {
          throw new Error('Expected a reserved workspace before client creation');
        }
        expect(
          await this.db.prisma.workspace.findUnique({ where: { id: run.workspaceId } })
        ).toMatchObject({ status: 'READY' });
        const provider = fakeEventProvider(
          this.delivery.session.AcpProcessHandle,
          options,
          async () => {
            expect(
              await this.db.prisma.agentInitialDelivery.findUnique({ where: { runId: run.id } })
            ).toMatchObject({ state: 'SENDING' });
          },
          new AcpNativeSessionTracker()
        );
        this.providerCollection.add(provider);
        return provider.handle;
      }
    );

    await mockWorktrees(this.delivery, async (name) => {
      const run = await this.db.prisma.agentRun.findUniqueOrThrow({
        where: { reservedWorkspaceId: name.replace('workspace-', '') },
      });
      expect(run.workspaceId).toBe(run.reservedWorkspaceId);
    });
  }

  async teardown() {
    try {
      releaseEventBoundaries();
      for (const provider of this.providers) {
        provider.response.resolve({ stopReason: 'end_turn' });
      }
      await Promise.allSettled(this.tasks);

      await stopRuntime(this.delivery);
    } finally {
      vi.restoreAllMocks();
      await destroyIntegrationDatabase(this.db);
    }
  }
}

export class EventMonitorFixture {
  db!: IntegrationDatabase;
  delivery!: Delivery;
  provider!: ReturnType<typeof fakeEventProvider>;
  launch!: Promise<unknown>;
  observe!: typeof import('@/backend/orchestration/agents/event-run/event-run-monitor.orchestrator').observeEventRun;

  async setup(turnLimitMinutes?: number) {
    this.db = await createIntegrationDatabase();
    this.delivery = await createEventDeliveryFixture(this.db, 'CLAUDE', false, true);

    if (turnLimitMinutes !== undefined) {
      await this.db.prisma.userSettings.upsert({
        where: { userId: 'default' },
        create: { userId: 'default', turnLimitMinutes },
        update: { turnLimitMinutes },
      });
    }
    const { factory, AcpNativeSessionTracker } = await mockProcessCreation();
    const providerCreated = Promise.withResolvers<void>();
    vi.spyOn(factory.AcpClientFactory.prototype, 'createClient').mockImplementation(
      ({ options }) => {
        this.provider = fakeEventProvider(
          this.delivery.session.AcpProcessHandle,
          options,
          undefined,
          new AcpNativeSessionTracker()
        );
        providerCreated.resolve();
        return Promise.resolve(this.provider.handle);
      }
    );

    await mockWorktrees(this.delivery);
    const launcher = await vi.importActual<
      typeof import('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator')
    >('@/backend/orchestration/agents/event-run/event-run-launch.orchestrator');
    ({ observeEventRun: this.observe } = await vi.importActual<
      typeof import('@/backend/orchestration/agents/event-run/event-run-monitor.orchestrator')
    >('@/backend/orchestration/agents/event-run/event-run-monitor.orchestrator'));
    this.launch = launcher.launchEventRun(this.delivery.claim, new AbortController().signal);
    await waitForEventFixture(
      providerCreated.promise.then(() => this.provider.called),
      'monitor provider startup',
      { settled: this.launch }
    );
  }

  async teardown() {
    vi.useRealTimers();
    releaseEventBoundaries();
    this.provider?.response.resolve({ stopReason: 'end_turn' });
    try {
      await this.launch;
    } finally {
      try {
        await stopRuntime(this.delivery);
      } finally {
        vi.restoreAllMocks();
        await destroyIntegrationDatabase(this.db);
      }
    }
  }

  row() {
    return this.db.prisma.agentRun.findUniqueOrThrow({ where: { id: this.delivery.claim.runId } });
  }
  async finish() {
    this.provider.response.resolve({ stopReason: 'end_turn' });
    await this.launch;
  }
}
