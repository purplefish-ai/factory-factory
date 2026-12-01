import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';

// Mock Prisma
const mockFindMany = vi.fn();

vi.mock('@/backend/db', () => ({
  prisma: {
    workspace: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
    },
  },
}));

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => mockLogger,
}));

vi.mock('@/backend/services/terminal', () => ({
  terminalSessionService: {
    recoverOrphanedSessions: vi.fn(async () => 0),
  },
}));

const mockInitializeWorktree = vi.fn();
const mockRecoverStaleProvisioningWorkspace = vi.fn();
const mockReleaseArchivedBlobs = vi.fn();
const mockIsInitializationPending = vi.fn();

import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { terminalSessionService } from '@/backend/services/terminal';
// Import after mocks are set up
import { workspaceMaintenanceService } from '@/backend/services/workspace';
import { reconciliationService } from './reconciliation.service';

describe('ReconciliationService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockRecoverStaleProvisioningWorkspace.mockReset().mockResolvedValue(true);
    mockReleaseArchivedBlobs
      .mockReset()
      .mockResolvedValue({ released: 0, batches: 1, complete: true });
    mockIsInitializationPending.mockReset().mockReturnValue(false);
    reconciliationService.configure({
      workspace: {
        initializeWorktree: (...args: unknown[]) => mockInitializeWorktree(...args),
        isInitializationPending: (workspaceId: string) => mockIsInitializationPending(workspaceId),
        findNeedingWorktree: () => workspaceMaintenanceService.findNeedingWorktree(),
        releaseArchivedBlobs: (signal: AbortSignal) => mockReleaseArchivedBlobs(signal),
        recoverStaleProvisioningWorkspace: (workspaceId: string, reason: string) =>
          mockRecoverStaleProvisioningWorkspace(workspaceId, reason),
      },
      terminal: {
        recoverOrphanedSessions: () => terminalSessionService.recoverOrphanedSessions(),
      },
    });
  });

  afterEach(async () => {
    await reconciliationService.stopPeriodicCleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('reconcile', () => {
    beforeEach(() => {
      reconciliationService.startPeriodicCleanup();
    });

    it('should initialize NEW workspaces', async () => {
      const newWorkspace = {
        id: 'ws-1',
        status: 'NEW',
        branchName: 'feature/test',
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([newWorkspace]);
      mockInitializeWorktree.mockResolvedValue(undefined);

      await reconciliationService.reconcile();

      expect(mockInitializeWorktree).toHaveBeenCalledWith('ws-1', {
        branchName: 'feature/test',
      });
    });

    it('skips a NEW workspace whose initialization is already queued', async () => {
      mockFindMany.mockResolvedValue([
        { id: 'ws-queued', status: 'NEW', branchName: null, project: { id: 'proj-1' } },
        { id: 'ws-new', status: 'NEW', branchName: null, project: { id: 'proj-1' } },
      ]);
      mockIsInitializationPending.mockImplementation((id: string) => id === 'ws-queued');
      mockInitializeWorktree.mockResolvedValue(undefined);

      await reconciliationService.reconcile();

      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
      expect(mockInitializeWorktree).toHaveBeenCalledWith('ws-new', { branchName: undefined });
    });

    it('should recover stale PROVISIONING workspaces', async () => {
      const now = new Date('2024-01-15T12:00:00Z');
      vi.setSystemTime(now);

      // Workspace that started provisioning 15 minutes ago (stale)
      const staleWorkspace = {
        id: 'ws-2',
        status: 'PROVISIONING',
        branchName: 'feature/stale',
        initStartedAt: new Date('2024-01-15T11:40:00Z'), // 20 minutes ago
        initScriptPid: null,
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([staleWorkspace]);
      await reconciliationService.reconcile();

      // Should NOT call initializeWorktree for stale PROVISIONING
      expect(mockInitializeWorktree).not.toHaveBeenCalled();
      expect(mockRecoverStaleProvisioningWorkspace).toHaveBeenCalledWith(
        'ws-2',
        expect.stringContaining('timed out')
      );
    });

    it('should not fail stale PROVISIONING workspaces while init script PID is running', async () => {
      const staleWorkspace = {
        id: 'ws-running',
        status: 'PROVISIONING',
        branchName: 'feature/slow-startup',
        initStartedAt: new Date('2024-01-15T11:40:00Z'),
        initScriptPid: 12_345,
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([staleWorkspace]);
      const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true);

      await reconciliationService.reconcile();

      expect(killSpy).toHaveBeenCalledWith(12_345, 0);
      expect(mockInitializeWorktree).not.toHaveBeenCalled();
      expect(mockRecoverStaleProvisioningWorkspace).not.toHaveBeenCalled();
    });

    it('should fail stale PROVISIONING workspaces when init script PID is not running', async () => {
      const staleWorkspace = {
        id: 'ws-dead',
        status: 'PROVISIONING',
        branchName: 'feature/dead-startup',
        initStartedAt: new Date('2024-01-15T11:40:00Z'),
        initScriptPid: 12_345,
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([staleWorkspace]);
      vi.spyOn(process, 'kill').mockImplementation(() => {
        const error = new Error('No such process') as NodeJS.ErrnoException;
        error.code = 'ESRCH';
        throw error;
      });

      await reconciliationService.reconcile();

      expect(mockRecoverStaleProvisioningWorkspace).toHaveBeenCalledWith(
        'ws-dead',
        expect.stringContaining('timed out')
      );
    });

    it('should handle mixed NEW and stale PROVISIONING workspaces', async () => {
      const now = new Date('2024-01-15T12:00:00Z');
      vi.setSystemTime(now);

      const newWorkspace = {
        id: 'ws-1',
        status: 'NEW',
        branchName: 'feature/new',
        project: { id: 'proj-1' },
      };

      const staleWorkspace = {
        id: 'ws-2',
        status: 'PROVISIONING',
        branchName: 'feature/stale',
        initStartedAt: new Date('2024-01-15T11:40:00Z'),
        initScriptPid: null,
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([newWorkspace, staleWorkspace]);
      mockInitializeWorktree.mockResolvedValue(undefined);

      await reconciliationService.reconcile();

      // NEW workspace should be initialized
      expect(mockInitializeWorktree).toHaveBeenCalledWith('ws-1', {
        branchName: 'feature/new',
      });

      expect(mockRecoverStaleProvisioningWorkspace).toHaveBeenCalledWith(
        'ws-2',
        expect.stringContaining('timed out')
      );
    });

    it('should handle errors gracefully when initializing NEW workspaces', async () => {
      const newWorkspace = {
        id: 'ws-1',
        status: 'NEW',
        branchName: 'feature/test',
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([newWorkspace]);
      mockInitializeWorktree.mockRejectedValue(new Error('Git clone failed'));

      // Should not throw
      await expect(reconciliationService.reconcile()).resolves.not.toThrow();
    });

    it('should handle errors gracefully when marking stale workspaces as failed', async () => {
      const now = new Date('2024-01-15T12:00:00Z');
      vi.setSystemTime(now);

      const staleWorkspace = {
        id: 'ws-2',
        status: 'PROVISIONING',
        branchName: 'feature/stale',
        initStartedAt: new Date('2024-01-15T11:40:00Z'),
        initScriptPid: null,
        project: { id: 'proj-1' },
      };

      mockFindMany.mockResolvedValue([staleWorkspace]);
      mockRecoverStaleProvisioningWorkspace.mockRejectedValue(new Error('Database error'));

      // Should not throw
      await expect(reconciliationService.reconcile()).resolves.not.toThrow();
    });
  });

  describe('startup', () => {
    const newWorkspace = (id: string) => ({
      id,
      status: 'NEW',
      branchName: `feature/${id}`,
      project: { id: 'proj-1' },
    });
    const staleWorkspace = {
      id: 'ws-stale',
      status: 'PROVISIONING',
      branchName: 'feature/stale',
      initStartedAt: new Date('2024-01-15T11:40:00Z'),
      initScriptPid: null,
      project: { id: 'proj-1' },
    };

    function pauseNextInitialization() {
      const started = deferred();
      const completion = deferred();
      mockInitializeWorktree.mockImplementationOnce(() => {
        started.resolve();
        return completion.promise;
      });
      return { started: started.promise, finish: completion.resolve };
    }

    beforeEach(() => {
      reconciliationService.startPeriodicCleanup();
    });

    it('recovers stale PROVISIONING workspaces inline without initializing NEW ones', async () => {
      mockFindMany.mockResolvedValue([newWorkspace('ws-new'), staleWorkspace]);

      await reconciliationService.recoverStaleProvisioningWorkspaces();

      expect(mockRecoverStaleProvisioningWorkspace).toHaveBeenCalledWith(
        'ws-stale',
        expect.stringContaining('timed out')
      );
      expect(mockInitializeWorktree).not.toHaveBeenCalled();
    });

    it('starts NEW workspace initialization without waiting for it', async () => {
      const initialization = pauseNextInitialization();
      mockFindMany.mockResolvedValue([newWorkspace('ws-1'), staleWorkspace]);

      const result = reconciliationService.startNewWorkspaceInitialization();

      expect(result).toBeUndefined();
      await initialization.started;
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
      expect(mockInitializeWorktree).toHaveBeenCalledWith('ws-1', { branchName: 'feature/ws-1' });
      // The startup pass leaves stale PROVISIONING rows to the inline recovery.
      expect(mockRecoverStaleProvisioningWorkspace).not.toHaveBeenCalled();

      initialization.finish();
      await reconciliationService.stopPeriodicCleanup();
    });

    it('initializes NEW workspaces one at a time', async () => {
      const first = pauseNextInitialization();
      mockFindMany.mockResolvedValue([newWorkspace('ws-1'), newWorkspace('ws-2')]);
      mockInitializeWorktree.mockResolvedValue(undefined);

      const secondStarted = deferred();
      mockInitializeWorktree.mockImplementationOnce(() => {
        secondStarted.resolve();
        return Promise.resolve();
      });
      reconciliationService.startNewWorkspaceInitialization();
      await first.started;
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);

      first.finish();
      await secondStarted.promise;
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(2);
      expect(mockInitializeWorktree).toHaveBeenLastCalledWith('ws-2', {
        branchName: 'feature/ws-2',
      });
    });

    it('stopPeriodicCleanup drains startup initialization and skips remaining workspaces', async () => {
      const first = pauseNextInitialization();
      mockFindMany.mockResolvedValue([newWorkspace('ws-1'), newWorkspace('ws-2')]);
      mockInitializeWorktree.mockResolvedValue(undefined);

      reconciliationService.startNewWorkspaceInitialization();
      await first.started;
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);

      let stopped = false;
      const stopPromise = reconciliationService.stopPeriodicCleanup().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(stopped).toBe(false);

      first.finish();
      await stopPromise;
      expect(stopped).toBe(true);
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
    });

    it('does not start after shutdown has begun', async () => {
      mockFindMany.mockResolvedValue([newWorkspace('ws-1')]);
      await reconciliationService.stopPeriodicCleanup();

      reconciliationService.startNewWorkspaceInitialization();
      await reconciliationService.stopPeriodicCleanup();

      expect(mockFindMany).not.toHaveBeenCalled();
      expect(mockInitializeWorktree).not.toHaveBeenCalled();
    });

    it('logs initialization and query failures without rejecting', async () => {
      mockFindMany.mockResolvedValueOnce([newWorkspace('ws-1')]);
      mockInitializeWorktree.mockRejectedValueOnce(new Error('Git clone failed'));

      const errorLogged = deferred();
      mockLogger.error.mockImplementationOnce(() => errorLogged.resolve());
      reconciliationService.startNewWorkspaceInitialization();
      await errorLogged.promise;
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to initialize workspace',
        expect.objectContaining({ message: 'Git clone failed' }),
        { workspaceId: 'ws-1' }
      );
      await reconciliationService.stopPeriodicCleanup();

      reconciliationService.startPeriodicCleanup();
      mockFindMany.mockRejectedValueOnce(new Error('Database error'));
      reconciliationService.startNewWorkspaceInitialization();
      await expect(reconciliationService.stopPeriodicCleanup()).resolves.toBeUndefined();
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to initialize NEW workspaces on startup',
        expect.objectContaining({ message: 'Database error' })
      );
    });

    it('holds periodic reconciliation until startup initialization settles', async () => {
      const initialization = pauseNextInitialization();
      mockFindMany.mockResolvedValue([newWorkspace('ws-1')]);
      vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();
      const reconciliationStarted = deferred();
      const reconcile = reconciliationService.reconcile.bind(reconciliationService);
      const reconcileSpy = vi.spyOn(reconciliationService, 'reconcile').mockImplementation(() => {
        reconciliationStarted.resolve();
        return reconcile();
      });

      reconciliationService.startNewWorkspaceInitialization();
      await initialization.started;
      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
      await vi.advanceTimersToNextTimerAsync();

      expect(reconcileSpy).not.toHaveBeenCalled();

      initialization.finish();
      await reconciliationStarted.promise;
      expect(reconcileSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('periodic cleanup', () => {
    it('runs workspace reconciliation and orphan cleanup on the periodic timer', async () => {
      mockFindMany.mockResolvedValue([]);
      const cleanupSpy = vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersToNextTimerAsync();

      expect(mockFindMany).toHaveBeenCalled();
      expect(cleanupSpy).toHaveBeenCalledTimes(1);
    });

    it('still runs orphan cleanup when workspace reconciliation fails', async () => {
      vi.spyOn(reconciliationService, 'reconcile').mockRejectedValue(new Error('reconcile failed'));
      const cleanupSpy = vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersToNextTimerAsync();

      expect(cleanupSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves the reconciliation error when orphan cleanup also fails', async () => {
      vi.spyOn(reconciliationService, 'reconcile').mockRejectedValue(new Error('reconcile failed'));
      const cleanupSpy = vi
        .spyOn(reconciliationService, 'cleanupOrphans')
        .mockRejectedValue(new Error('cleanup failed'));
      const runPeriodicReconciliation = Reflect.get(
        reconciliationService,
        'runPeriodicReconciliation'
      ) as () => Promise<void>;

      await expect(runPeriodicReconciliation.call(reconciliationService)).rejects.toThrow(
        'reconcile failed'
      );
      expect(cleanupSpy).toHaveBeenCalledTimes(1);
    });

    it('preserves falsy reconciliation errors after orphan cleanup runs', async () => {
      vi.spyOn(reconciliationService, 'reconcile').mockRejectedValue(undefined);
      const cleanupSpy = vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();
      const runPeriodicReconciliation = Reflect.get(
        reconciliationService,
        'runPeriodicReconciliation'
      ) as () => Promise<void>;

      await expect(runPeriodicReconciliation.call(reconciliationService)).rejects.toBeUndefined();
      expect(cleanupSpy).toHaveBeenCalledTimes(1);
    });

    it('does not start overlapping reconciliation runs while one is in progress', async () => {
      const releaseReconciliation: { current: (() => void) | null } = { current: null };
      const reconciliationSpy = vi
        .spyOn(reconciliationService, 'reconcile')
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseReconciliation.current = () => resolve();
            })
        )
        .mockResolvedValue(undefined);
      vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();

      expect(reconciliationSpy).toHaveBeenCalledTimes(1);

      if (releaseReconciliation.current) {
        releaseReconciliation.current();
      }
      await Promise.resolve();
      await vi.advanceTimersToNextTimerAsync();

      expect(reconciliationSpy).toHaveBeenCalledTimes(2);
    });

    it('waits for in-flight reconciliation before stopping', async () => {
      const releaseReconciliation: { current: (() => void) | null } = { current: null };
      const reconciliationSpy = vi
        .spyOn(reconciliationService, 'reconcile')
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseReconciliation.current = () => resolve();
            })
        )
        .mockResolvedValue(undefined);
      vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersToNextTimerAsync();

      let stopped = false;
      const stopPromise = reconciliationService.stopPeriodicCleanup().then(() => {
        stopped = true;
      });

      await Promise.resolve();
      expect(stopped).toBe(false);
      expect(reconciliationSpy).toHaveBeenCalledTimes(1);

      if (releaseReconciliation.current) {
        releaseReconciliation.current();
      }
      await stopPromise;
      expect(stopped).toBe(true);
      expect(reconciliationSpy).toHaveBeenCalledTimes(1);
    });

    it('does not initialize another workspace after shutdown starts', async () => {
      const releaseInitialization: { current: (() => void) | null } = { current: null };
      mockFindMany.mockResolvedValue([
        {
          id: 'ws-1',
          status: 'NEW',
          branchName: 'feature/first',
          project: { id: 'proj-1' },
        },
        {
          id: 'ws-2',
          status: 'NEW',
          branchName: 'feature/second',
          project: { id: 'proj-1' },
        },
      ]);
      mockInitializeWorktree
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseInitialization.current = resolve;
            })
        )
        .mockResolvedValue(undefined);
      vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersToNextTimerAsync();

      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
      expect(mockInitializeWorktree).toHaveBeenCalledWith('ws-1', {
        branchName: 'feature/first',
      });

      const stopPromise = reconciliationService.stopPeriodicCleanup();
      await Promise.resolve();

      if (releaseInitialization.current) {
        releaseInitialization.current();
      }
      await stopPromise;

      expect(mockInitializeWorktree).toHaveBeenCalledTimes(1);
    });
  });

  describe('archived workspace blob retention', () => {
    const interval = SERVICE_INTERVAL_MS.archivedWorkspaceBlobRetention;

    beforeEach(() => {
      mockFindMany.mockResolvedValue([]);
      vi.spyOn(reconciliationService, 'cleanupOrphans').mockResolvedValue();
    });

    it('runs one bounded release on its own interval, not at start', async () => {
      mockReleaseArchivedBlobs.mockResolvedValue({ released: 3, batches: 1, complete: true });

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersByTimeAsync(interval - 1);
      expect(mockReleaseArchivedBlobs).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(mockReleaseArchivedBlobs).toHaveBeenCalledOnce();
      expect(mockReleaseArchivedBlobs.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
      expect(mockLogger.info).toHaveBeenCalledWith(
        'Released archived workspace attachments and setup logs',
        { released: 3, batches: 1, complete: true }
      );
    });

    it('stays quiet once nothing is left to release', async () => {
      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersByTimeAsync(interval * 2);

      expect(mockReleaseArchivedBlobs).toHaveBeenCalledTimes(2);
      expect(mockLogger.info).not.toHaveBeenCalledWith(
        'Released archived workspace attachments and setup logs',
        expect.anything()
      );
    });

    it('aborts an in-flight release on stop and waits for it to drain', async () => {
      const release = Promise.withResolvers<void>();
      mockReleaseArchivedBlobs.mockImplementationOnce(async () => {
        await release.promise;
        return { released: 0, batches: 1, complete: false };
      });

      reconciliationService.startPeriodicCleanup();
      await vi.advanceTimersByTimeAsync(interval);
      const signal = mockReleaseArchivedBlobs.mock.calls[0]?.[0] as AbortSignal;

      let stopped = false;
      const stopPromise = reconciliationService.stopPeriodicCleanup().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(signal.aborted).toBe(true);
      expect(stopped).toBe(false);

      release.resolve();
      await stopPromise;
      expect(stopped).toBe(true);
      await vi.advanceTimersByTimeAsync(interval * 2);
      expect(mockReleaseArchivedBlobs).toHaveBeenCalledOnce();
    });
  });
});

describe('workspaceMaintenanceService.findNeedingWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should return NEW workspaces', async () => {
    const now = new Date('2024-01-15T12:00:00Z');
    vi.setSystemTime(now);

    const newWorkspace = {
      id: 'ws-1',
      status: 'NEW',
      project: { id: 'proj-1' },
    };

    mockFindMany.mockResolvedValue([newWorkspace]);

    const result = await workspaceMaintenanceService.findNeedingWorktree();

    expect(result).toContainEqual(expect.objectContaining(newWorkspace));
    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { status: 'NEW' },
          {
            status: 'PROVISIONING',
            initStartedAt: { lt: expect.any(Date) },
          },
        ],
      },
      include: {
        project: true,
        // Canonical collection freshness includes retained detached associations.
        prs: { orderBy: { id: 'asc' }, omit: { observation: true } },
        prMonitoring: { select: { enabled: true } },
        prDiscovery: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  });

  it('should return stale PROVISIONING workspaces (>10 minutes)', async () => {
    const now = new Date('2024-01-15T12:00:00Z');
    vi.setSystemTime(now);

    const staleWorkspace = {
      id: 'ws-2',
      status: 'PROVISIONING',
      initStartedAt: new Date('2024-01-15T11:40:00Z'), // 20 minutes ago
      project: { id: 'proj-1' },
    };

    mockFindMany.mockResolvedValue([staleWorkspace]);

    const result = await workspaceMaintenanceService.findNeedingWorktree();

    expect(result).toContainEqual(expect.objectContaining(staleWorkspace));

    // Verify the threshold calculation
    const callArgs = mockFindMany.mock.calls[0]![0];
    const threshold = callArgs.where.OR[1].initStartedAt.lt;
    expect(threshold.getTime()).toBe(now.getTime() - 10 * 60 * 1000);
  });

  it('should NOT return recent PROVISIONING workspaces (<10 minutes)', async () => {
    const now = new Date('2024-01-15T12:00:00Z');
    vi.setSystemTime(now);

    // This workspace started 5 minutes ago - should NOT be returned
    // (The filtering is done by Prisma, so we just verify the query is correct)
    mockFindMany.mockResolvedValue([]);

    const result = await workspaceMaintenanceService.findNeedingWorktree();

    expect(result).toEqual([]);

    // Verify the threshold is 10 minutes ago
    const callArgs = mockFindMany.mock.calls[0]![0];
    const threshold = callArgs.where.OR[1].initStartedAt.lt;
    const expectedThreshold = new Date(now.getTime() - 10 * 60 * 1000);
    expect(threshold.getTime()).toBe(expectedThreshold.getTime());
  });
});
