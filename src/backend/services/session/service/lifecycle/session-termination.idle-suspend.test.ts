import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import { SessionStatus } from '@/shared/core';
import { createDeferred, createTerminationHarness } from './session-lifecycle.test-helpers';

const idle = { stillIdle: async () => true, quiescentNow: () => true };

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  getCurrentProcessEnv: () => ({ NODE_ENV: 'test' }),
}));

vi.mock('@/backend/services/workspace', () => ({
  workspaceDataService: { findById: vi.fn() },
  workspaceNotificationService: { listPendingForDelivery: vi.fn(), markDelivered: vi.fn() },
}));

describe('SessionTerminationCoordinator.suspendIdleSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stops the runtime and marks the session idle, keeping what a user stop discards', async () => {
    const userStop = vi.spyOn(sessionBackgroundDeliveryService, 'userStop');
    const {
      coordinator,
      runtimeManager,
      repository,
      sessionDomainService,
      lifecycleEventService,
      workflowFinalizer,
      workspaceBridge,
    } = createTerminationHarness();

    await expect(coordinator.suspendIdleSession('session-1', idle)).resolves.toBe(true);

    expect(runtimeManager.stopAndQuiesce).toHaveBeenCalledWith('session-1');
    expect(repository.updateSessionIfStatus).toHaveBeenCalledWith(
      'session-1',
      { status: SessionStatus.IDLE },
      [SessionStatus.RUNNING]
    );
    expect(sessionDomainService.setRuntimeSnapshot).toHaveBeenLastCalledWith(
      'session-1',
      expect.objectContaining({ phase: 'idle', processState: 'stopped', activity: 'IDLE' })
    );
    expect(workspaceBridge.markSessionIdle).toHaveBeenCalledWith('workspace-1', 'session-1');
    // No transcript row, the queue stays, PR delivery keeps going, and a
    // ratchet session is neither finalized nor cleared.
    expect(lifecycleEventService.record).not.toHaveBeenCalled();
    expect(sessionDomainService.clearQueuedWork).not.toHaveBeenCalled();
    expect(userStop).not.toHaveBeenCalled();
    expect(workflowFinalizer.finalizeDeliberateStop).not.toHaveBeenCalled();
    expect(workflowFinalizer.clearInactiveSession).not.toHaveBeenCalled();
  });

  it.each([
    ['the async recheck', { stillIdle: async () => false, quiescentNow: () => true }],
    ['the same-tick check', { stillIdle: async () => true, quiescentNow: () => false }],
  ])('declines before reserving the stop when %s fails', async (_label, checks) => {
    const { coordinator, runtimeManager, lifecycleGate, repository, scope } =
      createTerminationHarness();
    const completeStop = vi.spyOn(scope, 'completeStop');
    const before = lifecycleGate.getGeneration('session-1');

    await expect(coordinator.suspendIdleSession('session-1', checks)).resolves.toBe(false);

    // Nothing in flight is fenced or reset by a suspend that did not happen.
    expect(lifecycleGate.getGeneration('session-1')).toBe(before);
    expect(completeStop).not.toHaveBeenCalled();
    expect(runtimeManager.stopAndQuiesce).not.toHaveBeenCalled();
    expect(repository.updateSessionIfStatus).not.toHaveBeenCalled();
  });

  it('runs the same-tick check after the async one, right before reserving', async () => {
    const { coordinator, lifecycleGate } = createTerminationHarness();
    const order: string[] = [];
    const reserve = vi.spyOn(lifecycleGate, 'reserveStop');

    await coordinator.suspendIdleSession('session-1', {
      stillIdle: async () => {
        order.push('stillIdle');
        return true;
      },
      quiescentNow: () => {
        order.push(`quiescentNow:${reserve.mock.calls.length}`);
        return true;
      },
    });

    expect(order).toEqual(['stillIdle', 'quiescentNow:0']);
    expect(reserve).toHaveBeenCalledTimes(1);
  });

  it('does nothing while another stop holds the session', async () => {
    const { coordinator, runtimeManager, lifecycleGate } = createTerminationHarness();
    const held = lifecycleGate.reserveStop('session-1');

    await expect(coordinator.suspendIdleSession('session-1', idle)).resolves.toBe(false);

    expect(runtimeManager.stopAndQuiesce).not.toHaveBeenCalled();
    held?.release();
  });

  it.each([
    ['USER_STOP', 'stop'],
    ['WORKSPACE_ARCHIVED', 'archive'],
    ['SESSION_CLOSED', 'delete'],
  ] as const)(
    'revokes %s during idle suspension before acknowledging it',
    async (reason, revocation) => {
      const finish = vi.fn(async () => undefined);
      const stopPrompts = vi.fn(async () => finish);
      const { coordinator, runtimeManager, lifecycleEventService } = createTerminationHarness({
        stopPrompts,
      });
      const stopping = createDeferred<void>();
      runtimeManager.stopAndQuiesce.mockImplementationOnce(() => stopping.promise);
      const suspended = coordinator.suspendIdleSession('session-1', idle);
      await vi.waitFor(() => expect(runtimeManager.stopAndQuiesce).toHaveBeenCalledTimes(1));
      const acknowledged = vi.fn();
      const stop = coordinator.stopSession('session-1', { reason }).then(acknowledged);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const early = acknowledged.mock.calls.length;
      stopping.resolve();
      await expect(suspended).resolves.toBe(true);
      await stop;
      expect(early).toBe(0);
      expect(stopPrompts).toHaveBeenCalledExactlyOnceWith('session-1', revocation);
      expect(lifecycleEventService.record).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledOnce();
    }
  );

  it('reports an explicit stop blocked by another reservation', async () => {
    const { coordinator, lifecycleGate } = createTerminationHarness();
    const held = lifecycleGate.reserveStop('s');
    try {
      await expect(coordinator.stopSession('s', { reason: 'USER_STOP' })).rejects.toThrow(/stop/i);
    } finally {
      held?.release();
    }
  });

  it('keeps the durable stop fenced when physical termination fails', async () => {
    const finish = vi.fn(async () => undefined);
    const { coordinator, runtimeManager } = createTerminationHarness({
      stopPrompts: async () => finish,
    });
    runtimeManager.stopAndQuiesce.mockRejectedValueOnce(new Error('still alive'));
    await expect(coordinator.stopSession('session-1', { reason: 'USER_STOP' })).rejects.toThrow(
      /unconfirmed/
    );
    expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('still settles the session when the runtime fails to stop cleanly', async () => {
    const { coordinator, runtimeManager, repository, sessionDomainService, scope, lifecycleGate } =
      createTerminationHarness();
    const settle = vi.spyOn(scope, 'settle');
    const completeStop = vi.spyOn(scope, 'completeStop');
    runtimeManager.stopAndQuiesce.mockRejectedValueOnce(new Error('group did not exit'));

    await expect(coordinator.suspendIdleSession('session-1', idle)).resolves.toBe(true);

    expect(settle).toHaveBeenCalledWith('session-1', 'stop');
    expect(completeStop).toHaveBeenCalledWith('session-1');
    // The reservation was released, so later work is not fenced.
    const next = lifecycleGate.reserveStop('session-1');
    expect(next).not.toBeNull();
    next?.release();

    expect(repository.updateSessionIfStatus).toHaveBeenCalled();
    expect(sessionDomainService.setRuntimeSnapshot).toHaveBeenLastCalledWith(
      'session-1',
      expect.objectContaining({ processState: 'stopped' })
    );
  });
});
