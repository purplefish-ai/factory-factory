import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceNotificationService } from '@/backend/services/workspace';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createLifecycleHarness } from './session-lifecycle.test-helpers';
import { SessionLifecycleService } from './session.lifecycle.service';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  getCurrentProcessEnv: () => ({ NODE_ENV: 'test' }),
}));

vi.mock('@/backend/services/workspace', () => ({
  workspaceDataService: { findById: vi.fn() },
  workspaceNotificationService: {
    listPendingForDelivery: vi.fn(),
    claimWake: vi.fn(),
    settleWake: vi.fn(),
    releaseWake: vi.fn(),
    markDelivered: vi.fn(),
  },
}));

vi.mock('@/backend/services/settings', () => ({
  userSettingsService: {
    get: vi.fn(async () => ({
      defaultWorkspacePermissions: 'STRICT',
    })),
  },
}));

it('creates isolated lifecycle harness state', () => {
  const first = createLifecycleHarness();
  const second = createLifecycleHarness();
  expect(first.repository.getSessionById).not.toBe(second.repository.getSessionById);
  expect(first.runtimeManager.getClient).not.toBe(second.runtimeManager.getClient);
});

it('preserves an explicit null lifecycle provider process ID', () =>
  expect(
    createLifecycleHarness({ providerProcessPid: null }).session.providerProcessPid
  ).toBeNull());

function createUnconfiguredFacade() {
  const dependencies = {
    startupCoordinator: {
      configure: vi.fn(),
      startSession: vi.fn(async () => undefined),
      restartSession: vi.fn(),
      getOrCreateSessionClient: vi.fn(),
      ensureSubagentBrowseSession: vi.fn(),
    },
    terminationCoordinator: {
      configure: vi.fn(),
      stopSession: vi.fn(),
      stopWorkspaceSessions: vi.fn(),
      stopAllClients: vi.fn(),
      suspendIdleSession: vi.fn(),
    },
    workflowFinalizer: {
      configure: vi.fn(),
      persistClosedSession: vi.fn(),
      recoverStaleRunningSessions: vi.fn(),
    },
    titleSynchronizer: { synchronize: vi.fn() },
  };
  const h = createLifecycleHarness();
  return {
    ...dependencies,
    service: new SessionLifecycleService({
      ...dependencies,
      runtimeManager: h.runtimeManager,
      lifecycleGate: h.lifecycleGate,
      contextService: h.contextService,
      sessionDomainService: h.sessionDomainService,
    }),
    session: h.session,
    workspaceBridge: h.workspaceBridge,
    messageQueueBridge: h.messageQueueBridge,
  };
}

describe('SessionLifecycleFacade', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 1,
      claimId: 'claim-1',
    });
  });

  it('blocks lifecycle operations until all bridges are configured', async () => {
    const {
      service,
      startupCoordinator,
      terminationCoordinator,
      workflowFinalizer,
      titleSynchronizer,
      session,
    } = createUnconfiguredFacade();
    const guardedOperations = [
      [() => service.startSession('unconfigured-start'), startupCoordinator.startSession],
      [() => service.restartSession('unconfigured-restart'), startupCoordinator.restartSession],
      [() => service.stopSession('unconfigured-stop'), terminationCoordinator.stopSession],
      [
        () => service.stopWorkspaceSessions('unconfigured-workspace'),
        terminationCoordinator.stopWorkspaceSessions,
      ],
      [() => service.stopAllClients(), terminationCoordinator.stopAllClients],
      [
        () =>
          service.suspendIdleSession('unconfigured-suspend', {
            stillIdle: async () => true,
            quiescentNow: () => true,
          }),
        terminationCoordinator.suspendIdleSession,
      ],
      [
        () => service.getOrCreateSessionClient('unconfigured-client'),
        startupCoordinator.getOrCreateSessionClient,
      ],
      [
        () => service.ensureSubagentBrowseSession('unconfigured-browse'),
        startupCoordinator.ensureSubagentBrowseSession,
      ],
    ] as const;

    for (const [invoke, collaborator] of guardedOperations) {
      await expect(invoke()).rejects.toThrow('SessionLifecycleService not configured');
      expect(collaborator).not.toHaveBeenCalled();
    }
    expect(() => service.persistClosedSession('unconfigured-closed')).toThrow(
      'SessionLifecycleService not configured'
    );
    expect(workflowFinalizer.persistClosedSession).not.toHaveBeenCalled();
    expect(() => service.recoverStaleRunningSessions()).toThrow(
      'SessionLifecycleService not configured'
    );
    expect(workflowFinalizer.recoverStaleRunningSessions).not.toHaveBeenCalled();

    expect(() => service.synchronizeTitle(session)).toThrow(
      'SessionLifecycleService not configured'
    );
    expect(titleSynchronizer.synchronize).not.toHaveBeenCalled();
  });

  it.each(['workflowFinalizer', 'terminationCoordinator', 'startupCoordinator'] as const)(
    'blocks startup after failed %s reconfiguration until a successful retry',
    async (stage) => {
      const facade = createUnconfiguredFacade();
      const {
        service,
        startupCoordinator,
        terminationCoordinator,
        workflowFinalizer,
        workspaceBridge,
        messageQueueBridge,
      } = facade;
      service.configure({ workspace: workspaceBridge });
      const failure = new Error('reconfiguration failed');
      facade[stage].configure.mockImplementationOnce(() => {
        throw failure;
      });
      const workspace = { ...workspaceBridge, markSessionIdle: vi.fn() };
      const bridges = {
        workspace,
        messageQueue: messageQueueBridge,
        archiveTranscript: { hydrate: vi.fn(async () => undefined) },
      };
      expect(() => service.configure(bridges)).toThrow(failure);
      await expect(service.startSession('session-1')).rejects.toThrow(
        'SessionLifecycleService not configured'
      );
      expect(startupCoordinator.startSession).not.toHaveBeenCalled();

      service.configure(bridges);
      await service.startSession('session-1');
      expect(startupCoordinator.startSession).toHaveBeenCalledOnce();
      expect(workflowFinalizer.configure).toHaveBeenLastCalledWith({
        workspace,
        archiveTranscript: bridges.archiveTranscript,
      });
      expect(terminationCoordinator.configure).toHaveBeenLastCalledWith({ workspace });
      expect(startupCoordinator.configure).toHaveBeenLastCalledWith({
        messageQueue: messageQueueBridge,
      });
    }
  );

  it('reports active work over a stopped snapshot without changing its timestamp', () => {
    const { service, session, runtimeManager, handle, sessionDomainService } =
      createLifecycleHarness();
    runtimeManager.getClient.mockReturnValue(handle);
    runtimeManager.isSessionWorking.mockReturnValue(true);
    const updatedAt = '2026-08-12T00:00:00.000Z';
    sessionDomainService.getRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'stopped',
      activity: 'IDLE',
      updatedAt,
    });
    expect(service.getRuntimeSnapshot(session.id)).toEqual({
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt,
    });
  });

  it('keeps a terminal turn error visible while refreshing live background work', () => {
    const { service, runtimeManager, sessionDomainService } = createLifecycleHarness();
    runtimeManager.isSessionWorking.mockReturnValue(true);
    runtimeManager.getClient.mockReturnValueOnce(
      unsafeCoerce({
        isPromptInFlight: false,
        nativeSessionTracker: {
          getControlRuntimeId: () => 'runtime',
          getBackgroundWork: () => ({
            backgroundTasks: [],
            runningSubagents: 0,
            activeGoals: 0,
          }),
        },
      })
    );
    sessionDomainService.getRuntimeSnapshot.mockReturnValueOnce({
      phase: 'error',
      processState: 'alive',
      activity: 'IDLE',
      errorMessage: 'Selected model is at capacity.',
      work: {
        promptInFlight: false,
        backgroundTasks: [{ id: 'old', name: 'pnpm test', kind: 'shell' }],
        runningSubagents: 0,
        activeGoals: 0,
      },
      updatedAt: '2026-10-28T14:26:26.000Z',
    });
    // An alive process with background work must not hide a terminal turn error.
    expect(service.getRuntimeSnapshot('runtime-session')).toMatchObject({
      phase: 'error',
      activity: 'IDLE',
      errorMessage: 'Selected model is at capacity.',
      work: { promptInFlight: false, backgroundTasks: [], runningSubagents: 0, activeGoals: 0 },
    });
  });

  it('skips the restart default continue prompt when notifications are queued', async () => {
    const { service, sendSessionMessage, tryDispatchNextMessage } = createLifecycleHarness();

    await service.restartSession('session-1');

    expect(tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
    expect(sendSessionMessage).not.toHaveBeenCalled();
  });

  it('installs the explicit restart assignment before recovered mail', async () => {
    const { service, sendSessionMessage, tryDispatchNextMessage } = createLifecycleHarness();

    await service.restartSession('session-1', {
      initialPrompt: 'Fix the failing checks',
      startupModePreset: 'non_interactive',
    });

    expect(tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
    expect(sendSessionMessage).toHaveBeenCalledWith(
      'session-1',
      'Fix the failing checks',
      expect.any(Array)
    );
    expect(sendSessionMessage).toHaveBeenCalledBefore(tryDispatchNextMessage);
  });
});
