import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpBrowseSessionUnavailableError } from '@/backend/services/session/service/acp/acp-runtime-manager';
import { AcpRuntimeQuiescence } from '@/backend/services/session/service/acp/acp-runtime-quiescence';
import { SessionService } from '@/backend/services/session/service/prompt/session.service';
import { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { userSettingsService } from '@/backend/services/settings';
import { workspaceNotificationService } from '@/backend/services/workspace';
import { SessionStatus } from '@/shared/core';
import {
  createDeferred,
  createDeferredCall,
  createLifecycleHarness,
  type LifecycleHarness,
} from './session-lifecycle.test-helpers';
import {
  SessionStartupCoordinator,
  type SessionStartupCoordinatorDependencies,
} from './session-startup.coordinator';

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

function createStartupCoordinator(
  harness: LifecycleHarness,
  overrides: Partial<SessionStartupCoordinatorDependencies> = {}
): SessionStartupCoordinator {
  const dependencies = {
    hydrateProviderHistory: async () => undefined,
    repository: harness.repository,
    contextService: harness.contextService,
    acpEnvironment: harness.acpEnvironment,
    runtimeManager: harness.runtimeManager,
    sessionDomainService: harness.sessionDomainService,
    sessionConfigService: harness.sessionConfigService,
    acpEventProcessor: harness.acpEventProcessor,
    runtimeExitCoordinator: { createHandlers: vi.fn(() => ({})) },
    lifecycleGate: harness.lifecycleGate,
    notificationDelivery: harness.notificationDeliveryService,
    sendSessionMessage: harness.sendSessionMessage,
    stopSession: (sessionId, options) => harness.service.stopSession(sessionId, options),
    ...overrides,
  } satisfies SessionStartupCoordinatorDependencies;
  const coordinator = new SessionStartupCoordinator(dependencies);
  coordinator.configure({ messageQueue: harness.messageQueueBridge });
  return coordinator;
}

function installRuntimeQuiescence(harness: LifecycleHarness) {
  const stopEntered = createDeferred<void>();
  const quiescence = new AcpRuntimeQuiescence({
    stopClient: harness.runtimeManager.stopClient,
  });
  harness.runtimeManager.runClientCreationOperation.mockImplementation(
    (sessionId, purpose, operation) =>
      quiescence.runClientCreationOperation(sessionId, purpose, operation)
  );
  harness.runtimeManager.stopAndQuiesce.mockImplementation((sessionId) => {
    stopEntered.resolve();
    return quiescence.stopAndQuiesce(sessionId);
  });
  return { stopEntered: stopEntered.promise };
}

describe('SessionStartupCoordinator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(userSettingsService, 'getTurnLimitMinutes').mockResolvedValue(null);
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue(null);
    vi.mocked(workspaceNotificationService.markDelivered).mockResolvedValue();
  });

  it('uses the saved Claude profile for both adapter startup and history hydration', async () => {
    const h = createLifecycleHarness({
      session: { provider: 'CLAUDE', claudeAccountId: 'work', providerSessionId: 'previous' },
    });
    const context = {
      accountId: 'work',
      configDir: '/profiles/work',
      env: { CLAUDE_CONFIG_DIR: '/profiles/work' },
    };
    const getRuntimeContext = vi.fn().mockResolvedValue(context);
    const hydrateProviderHistory = vi.fn().mockResolvedValue(undefined);
    const coordinator = createStartupCoordinator(h, {
      claudeAccounts: { getRuntimeContext },
      hydrateProviderHistory,
    });
    await coordinator.getOrCreateSessionClient('session-1');
    expect(getRuntimeContext).toHaveBeenCalledExactlyOnceWith('work', '/tmp/workspace');
    expect(h.runtimeManager.getOrCreateClient.mock.calls[0]?.[1]).toMatchObject({
      claudeAccountContext: context,
      resumeProviderSessionId: 'previous',
    });
    expect(hydrateProviderHistory.mock.calls[0]?.[1]).toMatchObject({
      claudeAccountId: 'work',
      claudeConfigDir: '/profiles/work',
    });
    const profile = h.runtimeManager.getOrCreateClient.mock.calls[0]?.[1].claudeAccountContext;
    expect(profile?.accountId).toBe('work');
    if (profile?.accountId) {
      getRuntimeContext.mockRejectedValueOnce(new Error('Pinned identity changed'));
      await expect(profile.recheckIdentity()).rejects.toThrow('Pinned identity changed');
      expect(getRuntimeContext).toHaveBeenNthCalledWith(2, 'work', '/tmp/workspace');
    }
  });

  it('fails startup when the saved Claude profile no longer verifies', async () => {
    const h = createLifecycleHarness({
      session: { provider: 'CLAUDE', claudeAccountId: 'work', providerSessionId: 'previous' },
    });
    const getRuntimeContext = vi.fn().mockRejectedValue(new Error('Claude profile needs sign-in'));
    const coordinator = createStartupCoordinator(h, { claudeAccounts: { getRuntimeContext } });
    await expect(coordinator.getOrCreateSessionClient('session-1')).rejects.toThrow(
      'Claude profile needs sign-in'
    );
    expect(getRuntimeContext).toHaveBeenCalledExactlyOnceWith('work', '/tmp/workspace');
    expect(h.runtimeManager.getOrCreateClient).not.toHaveBeenCalled();
  });

  it('keeps the default harness finalizer authority check immediately before completion', async () => {
    const h = createLifecycleHarness();
    const checking = createDeferred<void>();
    const cancelled = new Error('startup authority changed');
    const complete = vi.fn();
    const assertCurrent = vi.fn(() => {
      throw cancelled;
    });
    const finalizing = h.sessionConfigService.completeStartupConfiguration(h.session.id, {
      handle: h.handle,
      assertCurrent,
      beforeComplete: () => checking.promise,
      complete,
    });
    checking.resolve();
    await expect(finalizing).rejects.toBe(cancelled);
    expect(assertCurrent).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
  });

  it('reconciles a newly created client to durable and in-memory running state', async () => {
    const harness = createLifecycleHarness();
    const coordinator = createStartupCoordinator(harness);

    await expect(coordinator.getOrCreateSessionClient('session-1')).resolves.toBe(harness.handle);

    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.RUNNING,
    });
    expect(harness.sessionDomainService.setRuntimeSnapshot).toHaveBeenLastCalledWith('session-1', {
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: expect.any(String),
    });
  });

  it('keeps a resumed active task working when no prompt is in flight', async () => {
    const harness = createLifecycleHarness();
    harness.runtimeManager.isSessionWorking.mockReturnValue(true);
    const coordinator = createStartupCoordinator(harness);

    await coordinator.getOrCreateSessionClient('session-1');

    expect(harness.sessionDomainService.setRuntimeSnapshot).toHaveBeenLastCalledWith('session-1', {
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: expect.any(String),
    });
  });

  it('keeps the runtime creation fence pending through durable running reconciliation', async () => {
    // Catches releasing the runtime creation fence before the durable RUNNING write settles.
    const harness = createLifecycleHarness();
    const coordinator = createStartupCoordinator(harness);
    const runningPersistence = createDeferredCall<typeof harness.session>();
    const quiescence = new AcpRuntimeQuiescence({
      stopClient: harness.runtimeManager.stopClient,
    });
    let creationOperation: Promise<unknown> | undefined;
    harness.runtimeManager.runClientCreationOperation.mockImplementation(
      (sessionId, purpose, operation) => {
        creationOperation = quiescence.runClientCreationOperation(sessionId, purpose, operation);
        return creationOperation;
      }
    );
    harness.repository.updateSession.mockImplementationOnce(runningPersistence.run);

    const startup = coordinator.getOrCreateSessionClient('session-1');
    await runningPersistence.entered;
    expect(harness.runtimeManager.runClientCreationOperation).toHaveBeenCalledWith(
      'session-1',
      'active',
      expect.any(Function)
    );
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.RUNNING,
    });

    const stopReservation = harness.lifecycleGate.reserveStop('session-1');
    expect(stopReservation).not.toBeNull();
    let creationSettled = false;
    void creationOperation?.then(
      () => {
        creationSettled = true;
      },
      () => {
        creationSettled = true;
      }
    );
    await Promise.resolve();
    expect(creationSettled).toBe(false);

    runningPersistence.resolve(harness.session);
    await expect(startup).rejects.toThrow('Session is currently being stopped');
    await expect(creationOperation).rejects.toThrow('Session is currently being stopped');
    stopReservation?.release();
  });

  it('preserves the running-before-stopping restart probe order', async () => {
    const harness = createLifecycleHarness();
    const probes: string[] = [];
    harness.runtimeManager.isSessionRunning.mockImplementationOnce(() => {
      probes.push('running');
      return true;
    });
    harness.runtimeManager.isStopInProgress.mockImplementationOnce(() => {
      probes.push('stopping');
      return true;
    });
    const coordinator = createStartupCoordinator(harness);

    await expect(coordinator.restartSession('session-1')).rejects.toThrow(
      'Cannot restart: session is currently being stopped. Please try again shortly.'
    );

    expect(probes).toEqual(['running', 'stopping']);
  });

  it('stops the installed fallback handle if its metadata lookup fails', async () => {
    const h = createLifecycleHarness({
      providerSessionId: 'old',
      sessionCreationOutcome: {
        kind: 'resume_fallback',
        previousProviderSessionId: 'old',
        reason: 'load_failed',
      },
    });
    h.runtimeManager.getOrCreateClient.mockImplementationOnce(() => {
      h.runtimeManager.getClient.mockReturnValue(h.handle);
      h.repository.getSessionById.mockRejectedValue(new Error('metadata unavailable'));
      return Promise.resolve(h.handle);
    });
    await expect(h.service.getOrCreateSessionClient('session-1')).rejects.toThrow(
      'metadata unavailable'
    );
    expect(h.runtimeManager.stopClient).toHaveBeenCalledWith('session-1');
    expect(h.acpEventProcessor.clearSessionState).toHaveBeenCalledWith('session-1');
  });

  it('builds ACP startup options through the injected environment port', async () => {
    const { service, runtimeManager, acpEnvironment } = createLifecycleHarness({
      workspace: { parentWorkspaceId: 'parent-workspace' },
    });
    const mcpServers = [
      {
        name: 'child-workspace-tools',
        command: 'child-workspace-server',
        args: ['--stdio'],
        env: { FF_WORKSPACE_ID: 'workspace-1' },
      },
    ];
    acpEnvironment.getMcpServers.mockReturnValueOnce(mcpServers);

    await service.getOrCreateSessionClient('session-1');

    expect(acpEnvironment.getMcpServers).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'workspace-1', parentWorkspaceId: 'parent-workspace' })
    );
    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ mcpServers }),
      expect.any(Object),
      expect.any(Object)
    );
  });

  it('restores a stopped Codex session for browsing without activating it', async () => {
    const { service, repository, runtimeManager, handle, sessionDomainService } =
      createLifecycleHarness({
        provider: 'CODEX',
        providerSessionId: 'provider-session-existing',
      });
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 1,
      claimId: 'claim-1',
    });
    runtimeManager.getOrCreateClient.mockImplementationOnce((_id, options) => {
      expect(options).toMatchObject({
        purpose: 'browse',
        resumeProviderSessionId: 'provider-session-existing',
      });
      runtimeManager.getSubagentBrowseCapability.mockReturnValue({
        version: 1,
        list: true,
        read: true,
        notifications: true,
      });
      return Promise.resolve(handle);
    });

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(true);

    expect(repository.markWorkspaceHasHadSessions).not.toHaveBeenCalled();
    expect(repository.updateSession).not.toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ status: SessionStatus.RUNNING })
    );
    expect(workspaceNotificationService.claimWake).not.toHaveBeenCalled();
    expect(sessionDomainService.setRuntimeSnapshot).not.toHaveBeenCalled();
  });

  it('rejects stop before inspecting existing browse support', async () => {
    const harness = createLifecycleHarness();
    const runtimeStop = createDeferredCall<void>();
    harness.runtimeManager.stopAndQuiesce.mockImplementationOnce(runtimeStop.run);

    const stopPromise = harness.service.stopSession('session-1');
    await runtimeStop.entered;
    expect(harness.runtimeManager.stopAndQuiesce).toHaveBeenCalledWith('session-1');

    await expect(harness.service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);
    expect(harness.runtimeManager.getSubagentBrowseCapability).not.toHaveBeenCalled();

    runtimeStop.resolve(undefined);
    await stopPromise;
  });

  it('rejects a pending browse client before rechecking support after stop', async () => {
    const harness = createLifecycleHarness();
    const pendingClient = createDeferredCall<typeof harness.handle>();
    harness.runtimeManager.getPendingClient.mockImplementationOnce(pendingClient.run);

    const browseResult = harness.service.ensureSubagentBrowseSession('session-1');
    await pendingClient.entered;
    expect(harness.runtimeManager.getPendingClient).toHaveBeenCalledWith('session-1');
    await harness.service.stopSession('session-1');
    pendingClient.resolve(harness.handle);

    await expect(browseResult).resolves.toBe(false);
    expect(harness.runtimeManager.getSubagentBrowseCapability).toHaveBeenCalledOnce();
  });

  it('does not spawn a browse client without a stored provider session', async () => {
    const { service, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: null,
    });

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);

    expect(runtimeManager.getOrCreateClient).not.toHaveBeenCalled();
  });

  it('cleans a failed initial startup after an unsupported browse probe', async () => {
    const { service, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: null,
    });
    const generationBeforeBrowse = service.getStopGeneration('session-1');

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);
    runtimeManager.getOrCreateClient.mockRejectedValueOnce(new Error('spawn failed'));
    await expect(service.startSession('session-1')).rejects.toThrow('spawn failed');

    const sentinelGeneration = service.getStopGeneration('sentinel-session');
    const generationAfterFailure = service.getStopGeneration('session-1');
    expect(sentinelGeneration).toBeGreaterThan(generationBeforeBrowse);
    expect(generationAfterFailure).toBeGreaterThan(sentinelGeneration);
  });

  it('returns unsupported when the stopped session has no usable worktree', async () => {
    const { service, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
      worktreePath: null,
    });

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);

    expect(runtimeManager.getOrCreateClient).not.toHaveBeenCalled();
  });

  it('returns unsupported when the provider cannot restore the stored session', async () => {
    const { service, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    runtimeManager.getOrCreateClient.mockRejectedValueOnce(
      new AcpBrowseSessionUnavailableError('loadSession unsupported')
    );

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);
  });

  it('stops a browse-only client when the provider lacks sub-agent browsing', async () => {
    const { service, runtimeManager, acpEventProcessor } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    runtimeManager.isBrowseOnlySession.mockReturnValue(true);

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);

    expect(runtimeManager.stopClient).toHaveBeenCalledWith('session-1');
    expect(acpEventProcessor.clearSessionState).toHaveBeenCalledWith('session-1');
  });

  it('cancels an active startup that began before unsupported browse cleanup', async () => {
    const { service, session, repository, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    const activeSessionLookup = createDeferredCall<typeof session>();
    const browseStop = createDeferredCall<undefined>();
    repository.getSessionById.mockImplementationOnce(activeSessionLookup.run);
    runtimeManager.isBrowseOnlySession.mockReturnValue(true);
    runtimeManager.stopClient.mockImplementationOnce(browseStop.run);

    const activeStartup = service.getOrCreateSessionClient('session-1');
    await activeSessionLookup.entered;
    expect(repository.getSessionById).toHaveBeenCalledTimes(1);

    const browseResult = service.ensureSubagentBrowseSession('session-1');
    await browseStop.entered;
    expect(runtimeManager.stopClient).toHaveBeenCalledWith('session-1');

    activeSessionLookup.resolve(session);
    await expect(activeStartup).rejects.toThrow();

    browseStop.resolve(undefined);
    await expect(browseResult).resolves.toBe(false);
    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledTimes(1);
  });

  it('returns unsupported when concurrent browse cleanup invalidates its startup', async () => {
    const { service, session, repository, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    const firstSessionLookup = createDeferredCall<typeof session>();
    const secondSessionLookup = createDeferredCall<typeof session>();
    const browseStop = createDeferredCall<undefined>();
    repository.getSessionById
      .mockImplementationOnce(firstSessionLookup.run)
      .mockImplementationOnce(secondSessionLookup.run);
    runtimeManager.isBrowseOnlySession.mockReturnValue(true);
    runtimeManager.stopClient.mockImplementationOnce(browseStop.run);

    const firstBrowse = service.ensureSubagentBrowseSession('session-1');
    const secondBrowse = service.ensureSubagentBrowseSession('session-1');
    await Promise.all([firstSessionLookup.entered, secondSessionLookup.entered]);
    expect(repository.getSessionById).toHaveBeenCalledTimes(2);

    firstSessionLookup.resolve(session);
    await browseStop.entered;
    expect(runtimeManager.stopClient).toHaveBeenCalledWith('session-1');

    secondSessionLookup.resolve(session);
    await expect(secondBrowse).resolves.toBe(false);

    browseStop.resolve(undefined);
    await expect(firstBrowse).resolves.toBe(false);
    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledTimes(1);
  });

  it('does not let a failed browse creation clear a concurrent active startup context', async () => {
    const harness = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    const { service, handle, runtimeManager, acpEventProcessor } = harness;
    installRuntimeQuiescence(harness);
    const browseCreation = createDeferredCall<typeof handle>();
    const activeCreation = createDeferredCall<typeof handle>();
    runtimeManager.getOrCreateClient
      .mockImplementationOnce(browseCreation.run)
      .mockImplementationOnce(activeCreation.run);

    const browseResult = service
      .ensureSubagentBrowseSession('session-1')
      .catch((error: unknown) => error);
    await browseCreation.entered;
    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledTimes(1);
    const activeResult = service.getOrCreateSessionClient('session-1');
    await activeCreation.entered;
    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledTimes(2);

    browseCreation.reject(new Error('browse restore failed'));
    await expect(browseResult).resolves.toEqual(
      expect.objectContaining({ message: 'browse restore failed' })
    );
    expect(acpEventProcessor.clearSessionState).not.toHaveBeenCalled();

    runtimeManager.getClient.mockReturnValue(handle);
    activeCreation.resolve(handle);
    await expect(activeResult).resolves.toBe(handle);
  });

  it('omits provider-session persistence from browse-only runtime handlers', async () => {
    const { service, runtimeManager } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });

    await expect(service.ensureSubagentBrowseSession('session-1')).resolves.toBe(false);

    const handlers = runtimeManager.getOrCreateClient.mock.calls[0]?.[2];

    expect(handlers).toBeDefined();
    expect(handlers?.onSessionId).toBeUndefined();
  });

  it('promotes a restored browse client through the normal active startup path', async () => {
    const {
      service,
      repository,
      runtimeManager,
      handle,
      sessionDomainService,
      sessionConfigService,
    } = createLifecycleHarness({
      provider: 'CODEX',
      providerSessionId: 'provider-session-existing',
    });
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 1,
      claimId: 'claim-1',
    });
    runtimeManager.getOrCreateClient.mockImplementation((_id, options) => {
      if (options.purpose !== 'browse') {
        runtimeManager.getClient.mockReturnValue(handle);
      }
      if (options.purpose === 'browse') {
        runtimeManager.getSubagentBrowseCapability.mockReturnValue({
          version: 1,
          list: true,
          read: true,
          notifications: true,
        });
      }
      return Promise.resolve(handle);
    });

    await service.ensureSubagentBrowseSession('session-1');
    await expect(service.getOrCreateSessionClient('session-1')).resolves.toBe(handle);

    expect(runtimeManager.getOrCreateClient).toHaveBeenCalledTimes(2);
    expect(runtimeManager.getOrCreateClient.mock.calls[0]?.[1]).toMatchObject({
      purpose: 'browse',
    });
    expect(runtimeManager.getOrCreateClient.mock.calls[1]?.[1].purpose).toBeUndefined();
    expect(repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.RUNNING,
    });
    expect(sessionConfigService.applyConfiguredPermissionPreset).toHaveBeenCalledTimes(1);
    expect(workspaceNotificationService.claimWake).toHaveBeenCalledTimes(1);
    expect(sessionDomainService.enqueue).toHaveBeenCalledTimes(1);
  });

  it('does not retain a stop generation for a missing session', async () => {
    const { service, repository } = createLifecycleHarness();
    repository.getSessionById.mockResolvedValueOnce(null);
    const generationBeforeFailure = service.getStopGeneration('missing-session');

    await expect(service.startSession('missing-session')).rejects.toThrow(
      'Session not found: missing-session'
    );

    const sentinelGeneration = service.getStopGeneration('sentinel-session');
    const generationAfterFailure = service.getStopGeneration('missing-session');
    expect(sentinelGeneration).toBeGreaterThan(generationBeforeFailure);
    expect(generationAfterFailure).toBeGreaterThan(sentinelGeneration);
  });

  it('does not create a client when stop completes during the initial session lookup', async () => {
    const { service, session, repository, runtimeManager } = createLifecycleHarness();
    const sessionLookup = createDeferredCall<typeof session>();
    repository.getSessionById.mockImplementationOnce(sessionLookup.run);
    const startupGeneration = service.getStopGeneration('session-1');

    const startResult = service.startSession('session-1').catch((error) => error);
    await sessionLookup.entered;
    expect(repository.getSessionById).toHaveBeenCalledWith('session-1');

    await service.stopSession('session-1');
    sessionLookup.resolve(session);

    await expect(startResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    expect(runtimeManager.getOrCreateClient).not.toHaveBeenCalled();
    expect(service.getStopGeneration('session-1')).not.toBe(startupGeneration);
  });

  it('releases the stop generation when startup fails before creating a runtime', async () => {
    const { service, runtimeManager } = createLifecycleHarness();
    runtimeManager.getOrCreateClient.mockRejectedValueOnce(new Error('spawn failed'));
    const generationBeforeFailure = service.getStopGeneration('session-1');

    await expect(service.startSession('session-1')).rejects.toThrow('spawn failed');

    const sentinelGeneration = service.getStopGeneration('sentinel-session');
    expect(sentinelGeneration).toBeGreaterThan(generationBeforeFailure);
    expect(service.getStopGeneration('session-1')).toBeGreaterThan(sentinelGeneration);
  });

  it('does not retain a stop generation when client lookup cannot find the session', async () => {
    const { service, repository } = createLifecycleHarness();
    repository.getSessionById.mockResolvedValueOnce(null);
    const generationBeforeFailure = service.getStopGeneration('missing-session');

    await expect(service.getOrCreateSessionClient('missing-session')).rejects.toThrow(
      'Session not found: missing-session'
    );

    const sentinelGeneration = service.getStopGeneration('sentinel-session');
    const generationAfterFailure = service.getStopGeneration('missing-session');
    expect(sentinelGeneration).toBeGreaterThan(generationBeforeFailure);
    expect(generationAfterFailure).toBeGreaterThan(sentinelGeneration);
  });

  it('does not release a stop generation still owned by a concurrent startup', async () => {
    const firstPreset = createDeferredCall<'STRICT'>();
    const getPermissionPreset = vi
      .fn(() => Promise.resolve<'STRICT'>('STRICT'))
      .mockImplementationOnce(firstPreset.run);
    const { service, runtimeManager } = createLifecycleHarness({ getPermissionPreset });
    const startupGeneration = service.getStopGeneration('session-1');

    const firstStart = service.startSession('session-1');
    await firstPreset.entered;
    expect(getPermissionPreset).toHaveBeenCalledTimes(1);

    runtimeManager.getOrCreateClient.mockRejectedValueOnce(new Error('second spawn failed'));
    await expect(service.startSession('session-1')).rejects.toThrow('second spawn failed');

    firstPreset.resolve('STRICT');

    await expect(firstStart).resolves.toBeUndefined();
    expect(service.isStopGenerationCurrent('session-1', startupGeneration)).toBe(true);
  });

  it('finalizes an in-flight prompt after a duplicate running-session start is rejected', async () => {
    const harness = createLifecycleHarness();
    await harness.service.startSession('session-1', { initialPrompt: '' });
    harness.runtimeManager.getClient.mockReturnValue(harness.handle);
    const promptResult = createDeferredCall<{ stopReason: string }>();
    const promptRuntimeManager = {
      getClient: () => harness.handle,
      sendPrompt: vi.fn(promptResult.run),
      isSessionWorking: () => false,
    };
    const promptDomainService = new SessionDomainService();
    const promptService = new SessionService({
      runtimeManager: promptRuntimeManager as never,
      sessionDomainService: promptDomainService,
      acpEventProcessor: {
        getWorkspaceId: vi.fn(() => undefined),
        getProvider: vi.fn(() => 'CODEX'),
        beginPromptTurn: vi.fn(() => 'attempt-1'),
        finishPromptTurn: vi.fn(),
        finalizeOrphanedToolCalls: vi.fn(),
      } as never,
      promptTurnCompletionService: { schedule: vi.fn() } as never,
      lifecycleEventService: { record: vi.fn() } as never,
      lifecycleGate: {
        getGeneration: (sessionId) => harness.service.getStopGeneration(sessionId),
        isGenerationCurrent: (sessionId, generation) =>
          harness.service.isStopGenerationCurrent(sessionId, generation),
        isSessionStopping: (sessionId) => harness.service.isSessionStopping(sessionId),
      },
    });

    const prompt = promptService.sendSessionMessage('session-1', 'hello');
    await promptResult.entered;
    expect(promptRuntimeManager.sendPrompt).toHaveBeenCalledOnce();
    expect(promptDomainService.getRuntimeSnapshot('session-1')).toMatchObject({
      phase: 'running',
      activity: 'WORKING',
    });

    await expect(harness.service.startSession('session-1', { initialPrompt: '' })).rejects.toThrow(
      'Session is already running'
    );
    promptResult.resolve({ stopReason: 'end_turn' });
    await prompt;

    expect(promptDomainService.getRuntimeSnapshot('session-1')).toMatchObject({
      phase: 'idle',
      activity: 'IDLE',
    });
  });

  it('dispatches queued notifications after startup presets and skips the default continue prompt', async () => {
    const { service, sendSessionMessage, tryDispatchNextMessage, sessionConfigService } =
      createLifecycleHarness();
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 2,
      claimId: 'claim-1',
    });

    await service.startSession('session-1');

    expect(tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
    expect(sendSessionMessage).not.toHaveBeenCalled();
    const startupPresetOrder =
      sessionConfigService.applyStartupModePreset.mock.invocationCallOrder[0];
    const permissionPresetOrder =
      sessionConfigService.applyConfiguredPermissionPreset.mock.invocationCallOrder[0];
    const dispatchOrder = tryDispatchNextMessage.mock.invocationCallOrder[0];
    expect(startupPresetOrder).toBeDefined();
    expect(permissionPresetOrder).toBeDefined();
    expect(dispatchOrder).toBeDefined();
    expect(startupPresetOrder!).toBeLessThan(dispatchOrder!);
    expect(permissionPresetOrder!).toBeLessThan(dispatchOrder!);
  });

  it('installs the explicit assignment before dispatching recovered mail', async () => {
    const { service, sendSessionMessage, tryDispatchNextMessage } = createLifecycleHarness();
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 1,
      claimId: 'claim-1',
    });

    await service.startSession('session-1', { initialPrompt: 'Follow up' });

    expect(tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
    expect(sendSessionMessage).toHaveBeenCalledWith('session-1', 'Follow up');
    const dispatchOrder = tryDispatchNextMessage.mock.invocationCallOrder[0];
    const sendOrder = sendSessionMessage.mock.invocationCallOrder[0];
    expect(dispatchOrder).toBeDefined();
    expect(sendOrder).toBeDefined();
    expect(sendOrder!).toBeLessThan(dispatchOrder!);
  });

  it('does not complete startup when stop finishes during the initial prompt', async () => {
    const pendingPrompt = createDeferredCall<undefined>();
    const { service, sendSessionMessage } = createLifecycleHarness();
    sendSessionMessage.mockImplementationOnce(pendingPrompt.run);
    const startupGeneration = service.getStopGeneration('session-1');

    const startResult = service.startSession('session-1').catch((error) => error);
    await pendingPrompt.entered;
    expect(sendSessionMessage).toHaveBeenCalledWith('session-1', 'Continue with the task.');

    await service.stopSession('session-1');
    pendingPrompt.resolve(undefined);

    await expect(startResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    expect(service.getStopGeneration('session-1')).not.toBe(startupGeneration);
  });

  it('does not create a client after stop completes during permission resolution', async () => {
    const pendingPreset = createDeferredCall<'STRICT'>();
    const getPermissionPreset = vi.fn(pendingPreset.run);
    const { service, sendSessionMessage, runtimeManager } = createLifecycleHarness({
      getPermissionPreset,
    });
    const startupGeneration = service.getStopGeneration('session-1');

    const startResult = service.startSession('session-1').catch((error) => error);
    await pendingPreset.entered;
    expect(getPermissionPreset).toHaveBeenCalled();

    await service.stopSession('session-1');
    pendingPreset.resolve('STRICT');

    await expect(startResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    expect(runtimeManager.getOrCreateClient).not.toHaveBeenCalled();
    expect(sendSessionMessage).not.toHaveBeenCalled();
    expect(service.getStopGeneration('session-1')).not.toBe(startupGeneration);
  });

  it('does not publish startup capabilities after stop completes during the finalizer gate', async () => {
    const harness = createLifecycleHarness();
    const { stopEntered } = installRuntimeQuiescence(harness);
    const startupFinalization = createDeferredCall<void>();
    harness.sessionConfigService.completeStartupConfiguration.mockImplementationOnce(
      async (_id, params) => {
        await startupFinalization.run();
        await params.beforeComplete();
        params.assertCurrent();
        params.complete();
      }
    );

    const startResult = harness.service
      .startSession('session-1', { initialPrompt: '' })
      .catch((error: unknown) => error);
    await startupFinalization.entered;
    expect(harness.sessionConfigService.completeStartupConfiguration).toHaveBeenCalledOnce();

    const stopPromise = harness.service.stopSession('session-1');
    await stopEntered;
    expect(harness.runtimeManager.stopAndQuiesce).toHaveBeenCalledWith('session-1');
    const firstSettlement = await Promise.race([
      stopPromise.then(() => 'stopped' as const),
      new Promise<'blocked'>((resolve) => {
        setImmediate(() => resolve('blocked'));
      }),
    ]);

    expect(firstSettlement).toBe('blocked');
    startupFinalization.resolve(undefined);
    await stopPromise;

    await expect(startResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    expect(harness.sessionDomainService.emitDelta).not.toHaveBeenCalled();
  });

  it('keeps stop ahead of startup when runtime stop fails during running persistence', async () => {
    const harness = createLifecycleHarness();
    const { stopEntered } = installRuntimeQuiescence(harness);
    const runningPersistence = createDeferredCall<typeof harness.session>();
    harness.repository.updateSession.mockImplementationOnce(runningPersistence.run);
    harness.runtimeManager.stopClient.mockRejectedValueOnce(new Error('stop failed'));

    const startResult = harness.service
      .startSession('session-1', { initialPrompt: '' })
      .catch((error: unknown) => error);
    await runningPersistence.entered;
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.RUNNING,
    });

    const stopPromise = harness.service.stopSession('session-1', {
      cleanupTransientRatchetSession: false,
    });
    await stopEntered;
    expect(harness.runtimeManager.stopAndQuiesce).toHaveBeenCalledWith('session-1');
    const firstSettlement = await Promise.race([
      stopPromise.then(() => 'stopped' as const),
      new Promise<'blocked'>((resolve) => {
        setImmediate(() => resolve('blocked'));
      }),
    ]);

    expect(firstSettlement).toBe('blocked');
    runningPersistence.resolve(harness.session);
    await stopPromise;
    expect(harness.runtimeManager.stopClient).toHaveBeenCalledTimes(2);
    expect(harness.repository.updateSessionIfStatus).toHaveBeenCalled();
    await expect(startResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    expect(harness.sessionDomainService.setRuntimeSnapshot).toHaveBeenLastCalledWith(
      'session-1',
      expect.objectContaining({ phase: 'idle', processState: 'stopped', activity: 'IDLE' })
    );
  });

  it('does not fail startup when queued notification dispatch fails', async () => {
    const { service, sendSessionMessage, tryDispatchNextMessage } = createLifecycleHarness({
      tryDispatchNextMessage: () => Promise.reject(new Error('dispatch failed')),
    });
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue({
      workspaceId: 'workspace-1',
      revision: 1,
      claimId: 'claim-1',
    });

    await expect(service.startSession('session-1')).resolves.toBeUndefined();

    expect(tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
    expect(sendSessionMessage).not.toHaveBeenCalled();
  });

  it.each([
    'session lookup',
    'client creation',
    'startup preset',
    'permission preset',
    'notification recovery',
    'initial prompt',
  ] as const)('cancels startup after stop begins during %s', async (boundary) => {
    const harness = createLifecycleHarness();
    let releaseBoundary: () => void;
    let boundaryReached: Promise<void>;

    if (boundary === 'session lookup') {
      const deferred = createDeferredCall<typeof harness.session>();
      harness.repository.getSessionById.mockImplementationOnce(deferred.run);
      releaseBoundary = () => deferred.resolve(harness.session);
      boundaryReached = deferred.entered;
    } else if (boundary === 'client creation') {
      const deferred = createDeferredCall<typeof harness.handle>();
      harness.runtimeManager.getOrCreateClient.mockImplementationOnce(deferred.run);
      releaseBoundary = () => deferred.resolve(harness.handle);
      boundaryReached = deferred.entered;
    } else if (boundary === 'startup preset') {
      const deferred = createDeferredCall<void>();
      harness.sessionConfigService.applyStartupModePreset.mockImplementationOnce(deferred.run);
      releaseBoundary = () => deferred.resolve(undefined);
      boundaryReached = deferred.entered;
    } else if (boundary === 'permission preset') {
      const deferred = createDeferredCall<void>();
      harness.sessionConfigService.applyConfiguredPermissionPreset.mockImplementationOnce(
        deferred.run
      );
      releaseBoundary = () => deferred.resolve(undefined);
      boundaryReached = deferred.entered;
    } else if (boundary === 'notification recovery') {
      const deferred = createDeferredCall<null>();
      vi.mocked(workspaceNotificationService.claimWake).mockImplementationOnce(deferred.run);
      releaseBoundary = () => deferred.resolve(null);
      boundaryReached = deferred.entered;
    } else {
      const deferred = createDeferredCall<void>();
      harness.sendSessionMessage.mockImplementationOnce(deferred.run);
      releaseBoundary = () => deferred.resolve(undefined);
      boundaryReached = deferred.entered;
    }

    const startupResult = harness.service.startSession('session-1').catch((error) => error);
    await boundaryReached;
    const runningWritesBeforeStop = harness.repository.updateSession.mock.calls.filter(
      ([, update]) => update.status === SessionStatus.RUNNING
    ).length;

    const stopEntered = createDeferred<void>();
    harness.runtimeManager.stopAndQuiesce.mockImplementationOnce(() => {
      stopEntered.resolve();
      return Promise.resolve();
    });
    const stopPromise = harness.service.stopSession('session-1');
    await stopEntered.promise;
    expect(harness.runtimeManager.stopAndQuiesce).toHaveBeenCalledWith('session-1');
    releaseBoundary();
    await stopPromise;

    await expect(startupResult).resolves.toEqual(
      expect.objectContaining({ message: 'Session is currently being stopped' })
    );
    const runningWritesAfterStop = harness.repository.updateSession.mock.calls.filter(
      ([, update]) => update.status === SessionStatus.RUNNING
    ).length;
    expect(runningWritesAfterStop).toBe(runningWritesBeforeStop);
  });
});

vi.mock('@/backend/services/codex-accounts', () => ({
  NATIVE_DEFAULT_CODEX_ACCOUNT_ID: 'codex-native-default',
  codexAccountService: {
    getRuntimeContext: vi.fn(async (accountId = 'codex-native-default') => ({
      accountId,
      homeDir: '/test/codex',
      sessionsDir: '/test/codex/sessions',
      env: { CODEX_HOME: '/test/codex' },
    })),
    getPreviewRuntimeContext: vi.fn(async ({ accountId = 'codex-native-default' } = {}) => ({
      accountId,
      homeDir: '/test/codex',
      sessionsDir: '/test/codex/sessions',
      env: { CODEX_HOME: '/test/codex' },
    })),
    withAccountReservation: vi.fn(async (input, create) =>
      create(input.accountId ?? 'codex-native-default')
    ),
    getUsage: vi.fn(),
  },
}));
