import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { SessionStatus } from '@/shared/core';
import { createLifecycleTestSession } from './session-lifecycle.test-helpers';
import { SessionRuntimeExitCoordinator } from './session-runtime-exit.coordinator';
import { registerSessionRuntimeParticipants, SessionScope } from './session-scope';

const { mockTraceLog, mockTraceClose } = vi.hoisted(() => ({
  mockTraceLog: vi.fn(),
  mockTraceClose: vi.fn(),
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  getCurrentProcessEnv: () => ({ NODE_ENV: 'test' }),
}));

vi.mock('@/backend/services/session/service/logging/acp-trace-logger.service', () => ({
  acpTraceLogger: {
    log: mockTraceLog,
    closeSession: mockTraceClose,
  },
}));

type ExitCoordinatorHarness = ReturnType<typeof createExitCoordinatorHarness>;

function createExitCoordinatorHarness(options?: {
  browse?: boolean;
  lifecycleStopping?: boolean;
  explicitStopReserved?: boolean;
  bulkShutdownReserved?: boolean;
  domainService?: SessionDomainService;
}) {
  const session = createLifecycleTestSession();
  const repository = {
    getSessionById: vi.fn(async () => session),
    updateSession: vi.fn(async () => session),
  };
  const domain = {
    markError: vi.fn(),
    markProcessExit: vi.fn(),
  };
  const permission = {
    cancelPendingRequests: vi.fn(),
  };
  const processorHandlers = {
    onAcpEvent: vi.fn(),
  };
  const processor = {
    createRuntimeEventHandler: vi.fn(() => processorHandlers),
    clearSessionState: vi.fn(),
    clearStreamingState: vi.fn(),
    finalizeOrphanedToolCalls: vi.fn(),
    clearPendingToolCalls: vi.fn(),
    handleAcpLog: vi.fn(),
  };
  const promptCompletion = {
    clearSession: vi.fn(),
  };
  const lifecycleEvents = {
    record: vi.fn(async () => null),
  };
  const lifecycleGate = {
    isSessionStopping: vi.fn(() => options?.lifecycleStopping ?? false),
    isStopReserved: vi.fn(() => options?.explicitStopReserved ?? false),
    isBulkShutdownReserved: vi.fn(() => options?.bulkShutdownReserved ?? false),
    releaseShutdown: vi.fn(),
  };
  const workflowFinalizer = {
    finalizeRuntimeExit: vi.fn(async () => undefined),
    clearInactiveSession: vi.fn(),
  };
  const onSessionExit = vi.fn();
  const providerIdentityService = { reconcile: vi.fn(async () => undefined) };
  const scope = new SessionScope();
  registerSessionRuntimeParticipants(scope, {
    promptTurnCompletion: promptCompletion,
    queuedPrompts: { clearQueuedAcpPrompts: onSessionExit },
    acpEvents: { ...processor, clearReplaySuppression: vi.fn() },
    permissions: permission,
  });
  const coordinator = new SessionRuntimeExitCoordinator({
    repository,
    providerIdentityService,
    sessionDomainService: options?.domainService ?? domain,
    acpEventProcessor: processor,
    lifecycleEventService: lifecycleEvents,
    lifecycleGate,
    workflowFinalizer,
    scope,
  });
  const handlers = coordinator.createHandlers({
    sessionId: 'session-1',
    persistProviderSessionId: !options?.browse,
  });

  return {
    coordinator,
    providerIdentityService,
    handlers,
    repository,
    domain,
    permission,
    processor,
    processorHandlers,
    promptCompletion,
    lifecycleEvents,
    lifecycleGate,
    workflowFinalizer,
    onSessionExit,
    session,
  };
}

function runtimeExit(
  overrides: Partial<{
    exitCode: number | null;
    incarnationId: string;
    purpose: 'active' | 'browse';
    managed: boolean;
  }> = {}
) {
  return {
    sessionId: 'session-1',
    exitCode: 1,
    incarnationId: '11111111-1111-4111-8111-111111111111',
    purpose: 'active' as const,
    managed: false,
    ...overrides,
  };
}

describe('SessionRuntimeExitCoordinator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates ACP handlers and persists provider session identity for active runtimes', async () => {
    const harness = createExitCoordinatorHarness();

    await harness.handlers.onSessionId?.('session-1', 'provider-session-9');

    expect(harness.processor.createRuntimeEventHandler).toHaveBeenCalledWith('session-1');
    expect(harness.handlers.onAcpEvent).toBe(harness.processorHandlers.onAcpEvent);
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      providerSessionId: 'provider-session-9',
    });
    expect(mockTraceLog).toHaveBeenCalledWith('session-1', 'runtime_metadata', {
      type: 'provider_session_id',
      providerSessionId: 'provider-session-9',
    });
  });

  it('routes explicit rollover to the identity lifecycle owner', async () => {
    const harness = createExitCoordinatorHarness();
    const event = {
      sessionId: 'session-1',
      providerSessionId: 'new',
      provider: 'CODEX' as const,
      incarnationId: 'runtime-1',
      outcome: {
        kind: 'resume_fallback' as const,
        previousProviderSessionId: 'old',
        reason: 'load_failed' as const,
      },
      configOptions: [],
      assertCurrent: vi.fn(),
    };
    await harness.handlers.onProviderIdentityRollover?.(event);
    expect(harness.providerIdentityService.reconcile).toHaveBeenCalledWith(event);
    // Buffered output is written before the reset archives the old identity.
    expect(harness.processor.clearStreamingState).toHaveBeenCalledWith('session-1');
    expect(harness.processor.clearStreamingState.mock.invocationCallOrder[0]).toBeLessThan(
      harness.providerIdentityService.reconcile.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('propagates identity persistence failure to runtime startup', async () => {
    const harness = createExitCoordinatorHarness();
    harness.repository.updateSession.mockRejectedValue(new Error('write failed'));
    await expect(harness.handlers.onSessionId?.('session-1', 'new')).rejects.toThrow(
      'write failed'
    );
  });

  it('omits provider session persistence for browse runtimes', () => {
    const harness = createExitCoordinatorHarness({ browse: true });

    expect(harness.handlers.onSessionId).toBeUndefined();
  });

  it('public handleExit cleans up a browse exit without finalizing the active session', async () => {
    const harness = createExitCoordinatorHarness({ browse: true });

    await harness.coordinator.handleExit(runtimeExit({ purpose: 'browse' }));

    expect(harness.lifecycleGate.releaseShutdown).toHaveBeenCalledWith('session-1');
    expect(harness.processor.clearSessionState).toHaveBeenCalledWith('session-1');
    expect(mockTraceClose).toHaveBeenCalledWith('session-1');
    expect(harness.domain.markProcessExit).not.toHaveBeenCalled();
    expect(harness.repository.getSessionById).not.toHaveBeenCalled();
    expect(harness.workflowFinalizer.finalizeRuntimeExit).not.toHaveBeenCalled();
  });

  it('records runtime errors only for active runtimes', async () => {
    const active = createExitCoordinatorHarness();
    const browse = createExitCoordinatorHarness({ browse: true });
    const runtimeError = new Error('provider transport failed');

    await active.handlers.onRuntimeError!({
      sessionId: 'session-1',
      error: runtimeError,
      incarnationId: '11111111-1111-4111-8111-111111111111',
      purpose: 'active',
    });
    await browse.handlers.onRuntimeError!({
      sessionId: 'session-1',
      error: runtimeError,
      incarnationId: '22222222-2222-4222-8222-222222222222',
      purpose: 'browse',
    });

    expect(active.domain.markError).toHaveBeenCalledWith('session-1', 'provider transport failed');
    expect(browse.domain.markError).not.toHaveBeenCalled();
    expect(mockTraceLog).toHaveBeenCalledWith(
      'session-1',
      'runtime_error',
      expect.objectContaining({ message: 'provider transport failed' })
    );
  });

  it('uses the promoted runtime purpose for handlers created while browsing', async () => {
    const harness = createExitCoordinatorHarness({ browse: true });
    const runtimeError = new Error('promoted runtime failed');

    await harness.handlers.onRuntimeError?.({
      sessionId: 'session-1',
      error: runtimeError,
      incarnationId: '11111111-1111-4111-8111-111111111111',
      purpose: 'active',
    });

    expect(harness.domain.markError).toHaveBeenCalledWith('session-1', 'promoted runtime failed');
  });

  it('completes clean unmanaged exits without unexpected-exit history', async () => {
    const harness = createExitCoordinatorHarness();

    await harness.coordinator.handleExit(runtimeExit({ exitCode: 0 }));

    expect(harness.domain.markProcessExit).toHaveBeenCalledWith('session-1', 0);
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.COMPLETED,
    });
    expect(harness.lifecycleEvents.record).not.toHaveBeenCalled();
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
  });

  it('continues durable exit effects after the persisted status update fails', async () => {
    const harness = createExitCoordinatorHarness();
    harness.repository.updateSession.mockRejectedValueOnce(new Error('database write failed'));

    await harness.coordinator.handleExit(runtimeExit());

    expect(harness.lifecycleEvents.record).toHaveBeenCalledOnce();
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
  });

  it('continues workflow finalization when unexpected-exit history fails', async () => {
    const harness = createExitCoordinatorHarness();
    harness.lifecycleEvents.record.mockRejectedValueOnce(new Error('history write failed'));

    await harness.coordinator.handleExit(runtimeExit());

    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
  });

  it.each([
    [1, 'Session stopped: agent process exited unexpectedly (code 1).', '1'],
    [null, 'Session stopped: agent process exited unexpectedly.', 'signal'],
  ] as const)(
    'records unmanaged exit code %s with an incarnation-scoped dedupe key',
    async (exitCode, message, dedupeSuffix) => {
      const harness = createExitCoordinatorHarness();

      await harness.handlers.onRuntimeExit!(runtimeExit({ exitCode }));

      expect(harness.lifecycleEvents.record).toHaveBeenCalledWith({
        workspaceId: 'workspace-1',
        sessionId: 'session-1',
        kind: 'SESSION_STOPPED',
        reason: 'UNEXPECTED_EXIT',
        message,
        dedupeKey: `process-exit:11111111-1111-4111-8111-111111111111:${dedupeSuffix}`,
      });
    }
  );

  it.each([0, 1, null])(
    'publishes exit %s as expected when an explicit lifecycle stop owns it',
    async (exitCode) => {
      const domainService = new SessionDomainService();
      const harness = createExitCoordinatorHarness({
        lifecycleStopping: true,
        explicitStopReserved: true,
        domainService,
      });

      await harness.handlers.onRuntimeExit!(runtimeExit({ managed: true, exitCode }));

      expect(domainService.getRuntimeSnapshot('session-1')).toMatchObject({
        phase: 'idle',
        processState: 'stopped',
        lastExit: { code: exitCode, unexpected: false },
      });
      expect(harness.repository.updateSession).not.toHaveBeenCalled();
      expect(harness.lifecycleEvents.record).not.toHaveBeenCalled();
      expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['runtime-managed', false, SessionStatus.FAILED],
    ['shutdown-managed', true, SessionStatus.IDLE],
  ] as const)(
    'persists the appropriate status for %s exits without an explicit stop reservation',
    async (_caseName, bulkShutdownReserved, status) => {
      const domainService = new SessionDomainService();
      const harness = createExitCoordinatorHarness({
        lifecycleStopping: bulkShutdownReserved,
        bulkShutdownReserved,
        domainService,
      });

      await harness.handlers.onRuntimeExit!(runtimeExit({ managed: true, exitCode: null }));

      expect(domainService.getRuntimeSnapshot('session-1')).toMatchObject({
        phase: bulkShutdownReserved ? 'idle' : 'error',
        lastExit: { code: null, unexpected: !bulkShutdownReserved },
      });
      expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
        status,
      });
      expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
    }
  );

  it('prepares active runtime state and delegates workflow-specific exit effects', async () => {
    const harness = createExitCoordinatorHarness({ lifecycleStopping: true });

    await harness.coordinator.handleExit(runtimeExit());

    expect(harness.promptCompletion.clearSession).toHaveBeenCalledWith('session-1');
    expect(harness.onSessionExit).toHaveBeenCalledWith('session-1');
    expect(harness.processor.finalizeOrphanedToolCalls).toHaveBeenCalledWith(
      'session-1',
      'runtime_exit'
    );
    expect(harness.processor.clearSessionState).toHaveBeenCalledWith('session-1');
    expect(harness.permission.cancelPendingRequests).toHaveBeenCalledWith('session-1');
    expect(mockTraceLog).toHaveBeenCalledWith('session-1', 'runtime_exit', { exitCode: 1 });
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledWith({
      session: harness.session,
      sessionId: 'session-1',
    });
  });

  it('continues cleanup when the session-exit callback fails', async () => {
    const harness = createExitCoordinatorHarness();
    harness.onSessionExit.mockImplementationOnce(() => {
      throw new Error('queue cleanup failed');
    });

    await harness.coordinator.handleExit(runtimeExit());

    expect(harness.processor.finalizeOrphanedToolCalls).toHaveBeenCalledWith(
      'session-1',
      'runtime_exit'
    );
    expect(harness.processor.clearSessionState).toHaveBeenCalledWith('session-1');
    expect(harness.permission.cancelPendingRequests).toHaveBeenCalledWith('session-1');
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.FAILED,
    });
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
  });

  it('closes the trace without active finalization when browse cleanup fails', async () => {
    const harness = createExitCoordinatorHarness({ browse: true });
    harness.processor.clearSessionState.mockImplementationOnce(() => {
      throw new Error('browse cleanup failed');
    });

    await expect(
      harness.coordinator.handleExit(runtimeExit({ purpose: 'browse' }))
    ).rejects.toThrow('browse cleanup failed');

    expect(mockTraceClose).toHaveBeenCalledWith('session-1');
    expect(harness.domain.markProcessExit).not.toHaveBeenCalled();
    expect(harness.workflowFinalizer.finalizeRuntimeExit).not.toHaveBeenCalled();
  });

  it('isolates a failing teardown disposer and still records the exit', async () => {
    const harness = createExitCoordinatorHarness();
    harness.promptCompletion.clearSession.mockImplementationOnce(() => {
      throw new Error('active preparation failed');
    });

    await harness.coordinator.handleExit(runtimeExit());

    // Session scope disposers are independent: one failure cannot skip the rest
    // or leave the exit unrecorded.
    expect(harness.onSessionExit).toHaveBeenCalledWith('session-1');
    expect(harness.processor.clearSessionState).toHaveBeenCalledWith('session-1');
    expect(harness.permission.cancelPendingRequests).toHaveBeenCalledWith('session-1');
    expect(harness.domain.markProcessExit).toHaveBeenCalled();
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalledOnce();
    expect(mockTraceClose).toHaveBeenCalledWith('session-1');
  });

  it('closes the trace in finally when inactive cleanup fails', async () => {
    const harness: ExitCoordinatorHarness = createExitCoordinatorHarness();
    harness.workflowFinalizer.clearInactiveSession.mockImplementationOnce(() => {
      throw new Error('inactive cleanup failed');
    });

    await expect(harness.coordinator.handleExit(runtimeExit())).rejects.toThrow(
      'inactive cleanup failed'
    );

    expect(mockTraceClose).toHaveBeenCalledWith('session-1');
  });
});

it('finalizes a failed runtime even when delivery fencing fails', async () => {
  const pause = vi
    .spyOn(sessionBackgroundDeliveryService, 'runtimeFailure')
    .mockRejectedValue(new Error('database unavailable'));
  const harness = createExitCoordinatorHarness();
  try {
    await expect(harness.coordinator.handleExit(runtimeExit())).resolves.toBeUndefined();
    expect(pause).toHaveBeenCalledWith('session-1');
    expect(harness.repository.updateSession).toHaveBeenCalledWith('session-1', {
      status: SessionStatus.FAILED,
    });
    expect(harness.workflowFinalizer.finalizeRuntimeExit).toHaveBeenCalled();
    expect(harness.permission.cancelPendingRequests).toHaveBeenCalledWith('session-1');
  } finally {
    pause.mockRestore();
  }
});
