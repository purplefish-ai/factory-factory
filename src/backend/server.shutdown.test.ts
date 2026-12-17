import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Application } from '@/backend/app-context';
import { deferred } from '@/test-utils/deferred';

vi.mock('@/backend/routers/websocket', async () => ({
  createWebSocketServers: (
    await vi.importActual<typeof import('./routers/websocket/websocket-servers')>(
      './routers/websocket/websocket-servers'
    )
  ).createWebSocketServers,
  createChatUpgradeHandler: vi.fn(() => vi.fn()),
  createTerminalUpgradeHandler: vi.fn(() => vi.fn()),
  createSetupTerminalUpgradeHandler: vi.fn(() => vi.fn()),
  createDevLogsUpgradeHandler: vi.fn(() => vi.fn()),
  createPostRunLogsUpgradeHandler: vi.fn(() => vi.fn()),
  createSnapshotsUpgradeHandler: vi.fn(() => vi.fn()),
  createVoiceUpgradeHandler: vi.fn(() => vi.fn()),
  disposeChatTransportForApplication: vi.fn(),
  disposeSnapshotsHandlerState: vi.fn(),
}));

vi.mock('@/backend/trpc/index', () => ({
  appRouter: {},
  createContext: vi.fn(() => () => ({})),
}));

vi.mock('@trpc/server/adapters/express', () => ({
  createExpressMiddleware: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));

import { createServer, disposeApplication } from './server';
import { createTestHarness as createBaseTestHarness } from './server.test-helpers';

/** Paths of every mock in the graph that has been called, sorted. */
function calledMocks(application: Application): string[] {
  const called: string[] = [];
  const visit = (value: unknown, path: string) => {
    if (vi.isMockFunction(value)) {
      if (value.mock.calls.length > 0) {
        called.push(path);
      }
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        visit(child, `${path}.${key}`);
      }
    }
  };
  visit(application.services, 'services');
  visit(application.lifecycle, 'lifecycle');
  return called.sort();
}

function createTestHarness() {
  const harness = createBaseTestHarness();
  const services = Object.assign(harness.services, {
    applicationUpdateService: { stop: vi.fn(async () => undefined) },
  });
  const portSharesCleaned = deferred();
  services.portShareService.cleanup.mockImplementationOnce(() => {
    portSharesCleaned.resolve();
    return Promise.resolve(undefined);
  });
  return { ...harness, services, portSharesCleaned: portSharesCleaned.promise };
}

type Harness = ReturnType<typeof createTestHarness>;

const jobStops = ({ services, lifecycle }: Harness) => ({
  applicationUpdates: vi.mocked(services.applicationUpdateService.stop),
  reconciliation: vi.mocked(services.reconciliationService.stopPeriodicCleanup),
  prSync: vi.mocked(services.schedulerService.stop),
  snapshotReconciliation: vi.mocked(lifecycle.snapshotReconciliation.stop),
  ratchet: vi.mocked(services.ratchetService.stop),
  periodicTasks: vi.mocked(services.periodicTaskService.stop),
  worktreeTrash: vi.mocked(services.worktreeTrashReclaimer.stop),
});

describe('server background job shutdown', () => {
  const servers: ReturnType<typeof createServer>[] = [];

  const createTestServer = (application: Application) => {
    const server = createServer(application, 0);
    servers.push(server);
    return server;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const server of servers) {
      await server.stop();
    }
    servers.length = 0;
  });

  it('signals every job before any drain completes or teardown begins', async () => {
    const harness = createTestHarness();
    const stops = jobStops(harness);
    const drains = Object.values(stops).map((stop) => {
      const drain = deferred<undefined>();
      stop.mockReturnValueOnce(drain.promise);
      return drain;
    });
    const server = createTestServer(harness.application);

    const stopping = server.stop();

    for (const stop of Object.values(stops)) {
      expect(stop).toHaveBeenCalledOnce();
      expect(stop.mock.invocationCallOrder[0]).toBeLessThan(
        harness.services.agentRuntime.stop.mock.invocationCallOrder[0] ?? 0
      );
    }
    await harness.portSharesCleaned;
    expect(harness.services.portShareService.cleanup).toHaveBeenCalledOnce();
    expect(harness.lifecycle.database.$disconnect).not.toHaveBeenCalled();

    for (const drain of drains) {
      drain.resolve(undefined);
    }
    await stopping;
    expect(harness.lifecycle.database.$disconnect).toHaveBeenCalledOnce();
  });

  it('waits for the slowest drain rather than the sum of them', async () => {
    const harness = createTestHarness();
    const durations = {
      applicationUpdates: 3500,
      reconciliation: 1000,
      prSync: 2000,
      snapshotReconciliation: 4200,
      ratchet: 3000,
      periodicTasks: 1500,
      worktreeTrash: 2500,
    };
    for (const [job, stop] of Object.entries(jobStops(harness))) {
      const ms = durations[job as keyof typeof durations];
      stop.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, ms)));
    }
    const server = createTestServer(harness.application);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const stopping = server.stop();

    await vi.advanceTimersByTimeAsync(4199);
    expect(harness.lifecycle.database.$disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    expect(harness.lifecycle.database.$disconnect).toHaveBeenCalledOnce();
  });

  it('logs a failing stop without blocking the other jobs or the disconnect', async () => {
    const harness = createTestHarness();
    const failure = new Error('pr sync stop failed');
    vi.mocked(harness.services.schedulerService.stop).mockRejectedValueOnce(failure);
    vi.mocked(harness.services.ratchetService.stop).mockImplementationOnce(() => {
      throw new Error('ratchet stop threw');
    });
    const server = createTestServer(harness.application);

    await server.stop();

    for (const stop of Object.values(jobStops(harness))) {
      expect(stop).toHaveBeenCalledOnce();
    }
    expect(harness.logger.error).toHaveBeenCalledWith('Failed to stop background job', failure, {
      job: 'pr-poll',
    });
    expect(harness.logger.error).toHaveBeenCalledWith(
      'Failed to stop background job',
      expect.objectContaining({ message: 'ratchet stop threw' }),
      { job: 'pr-event-poll' }
    );
    expect(harness.lifecycle.eventCollector.stop).toHaveBeenCalledOnce();
    expect(harness.services.workspaceGitStateService.stop).toHaveBeenCalledOnce();
    expect(harness.lifecycle.database.$disconnect).toHaveBeenCalledOnce();
  });

  it('disconnects the database only after every drain has settled', async () => {
    const harness = createTestHarness();
    const drains = Object.values(jobStops(harness)).map((stop) => {
      const drain = deferred<undefined>();
      stop.mockReturnValueOnce(drain.promise);
      return drain;
    });
    const server = createTestServer(harness.application);

    const stopping = server.stop();
    await harness.portSharesCleaned;
    expect(harness.services.portShareService.cleanup).toHaveBeenCalledOnce();
    // Settle in reverse so the last drain to finish is the first one signalled.
    const [first, ...rest] = drains;
    for (const drain of rest.reverse()) {
      drain.resolve(undefined);
      await new Promise((resolve) => setImmediate(resolve));
      expect(harness.lifecycle.database.$disconnect).not.toHaveBeenCalled();
    }
    first?.resolve(undefined);
    await stopping;
    expect(harness.lifecycle.database.$disconnect).toHaveBeenCalledOnce();
  });

  it('cancels Codex logins after sessions stop and backstops every job before disconnecting', async () => {
    const harness = createTestHarness();
    const server = createTestServer(harness.application);

    await server.stop();

    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0] ?? 0;
    const { services, lifecycle } = harness;
    expect(services.codexAccountService.shutdown).toHaveBeenCalledOnce();
    expect(order(services.sessionLifecycleService.stopAllClients)).toBeLessThan(
      order(services.codexAccountService.shutdown)
    );
    expect(lifecycle.jobs.stopAll).toHaveBeenCalledOnce();
    expect(order(services.workspaceGitStateService.stop)).toBeLessThan(
      order(lifecycle.jobs.stopAll)
    );
    expect(order(lifecycle.jobs.stopAll)).toBeLessThan(order(lifecycle.database.$disconnect));
  });

  it('logs a failing step, still disconnects the database, then rejects', async () => {
    const harness = createTestHarness();
    const failure = new Error('session stop failed');
    harness.services.sessionLifecycleService.stopAllClients.mockRejectedValueOnce(failure);
    // Not tracked for afterEach: its stop rejects by design.
    const server = createServer(harness.application, 0);

    await expect(server.stop()).rejects.toMatchObject({ errors: [failure] });

    expect(harness.logger.error).toHaveBeenCalledWith(
      'Failed to stop application component',
      failure,
      { step: 'sessions' }
    );
    expect(harness.services.codexAccountService.shutdown).toHaveBeenCalledOnce();
    expect(harness.lifecycle.database.$disconnect).toHaveBeenCalledOnce();
    expect(harness.logger.info).not.toHaveBeenCalledWith('Graceful cleanup completed');
  });

  it('stops exactly the same application components as disposeApplication', async () => {
    const withOptionalServices = () => {
      const harness = createTestHarness();
      Object.assign(harness.services, {
        workspaceMetadata: { stop: vi.fn(async () => undefined) },
      });
      return harness;
    };
    const serverHarness = withOptionalServices();
    const server = createTestServer(serverHarness.application);
    // Construction registers interceptors; only teardown calls are compared.
    vi.clearAllMocks();
    await server.stop();

    const disposedHarness = withOptionalServices();
    await disposeApplication(disposedHarness.application);

    const serverStops = calledMocks(serverHarness.application);
    expect(serverStops).toEqual(calledMocks(disposedHarness.application));
    expect(serverStops).toEqual(
      expect.arrayContaining([
        'services.applicationUpdateService.stop',
        'services.workspaceMetadata.stop',
        'services.codexAccountService.shutdown',
        'lifecycle.jobs.stopAll',
        'lifecycle.database.$disconnect',
      ])
    );
  });

  it('keeps Git state and the event collector live until their upstream drains settle', async () => {
    const harness = createTestHarness();
    const prSync = deferred<undefined>();
    const snapshots = deferred<undefined>();
    const eventCollectorStopped = deferred();
    harness.lifecycle.eventCollector.stop.mockImplementationOnce(() =>
      eventCollectorStopped.resolve()
    );
    vi.mocked(harness.services.schedulerService.stop).mockReturnValueOnce(prSync.promise);
    vi.mocked(harness.lifecycle.snapshotReconciliation.stop).mockReturnValueOnce(snapshots.promise);
    const server = createTestServer(harness.application);

    const stopping = server.stop();
    await harness.portSharesCleaned;
    expect(harness.services.portShareService.cleanup).toHaveBeenCalledOnce();
    expect(harness.lifecycle.eventCollector.stop).not.toHaveBeenCalled();
    prSync.resolve(undefined);
    await eventCollectorStopped.promise;
    expect(harness.lifecycle.eventCollector.stop).toHaveBeenCalledOnce();
    expect(harness.services.workspaceGitStateService.stop).not.toHaveBeenCalled();
    snapshots.resolve(undefined);
    await stopping;
    expect(harness.services.workspaceGitStateService.stop).toHaveBeenCalledOnce();
  });
});
