import { toError } from '@/backend/lib/error-utils';
import { isProcessRunning } from '@/backend/lib/process-liveness';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('reconciliation');

interface WorkspaceNeedingWorktree {
  id: string;
  status: string;
  branchName: string | null;
  initStartedAt: Date | null;
  initScriptPid: number | null;
}

/** Workspace capabilities needed for reconciliation, injected at startup. */
export interface ReconciliationWorkspaceBridge {
  recoverStaleProvisioningWorkspace(workspaceId: string, reason: string): Promise<boolean>;
  initializeWorktree(
    workspaceId: string,
    options?: { branchName?: string; useExistingBranch?: boolean }
  ): Promise<void>;
  /** A queued initialization may legitimately leave a workspace NEW for minutes. */
  isInitializationPending(workspaceId: string): boolean;
  findNeedingWorktree(): Promise<WorkspaceNeedingWorktree[]>;
  /** One bounded run of the archived-workspace attachment and setup-log release. */
  releaseArchivedBlobs(
    signal: AbortSignal
  ): Promise<{ released: number; batches: number; complete: boolean }>;
}

export interface ReconciliationTerminalBridge {
  recoverOrphanedSessions(): Promise<number>;
}

/** Job names this service registers with the shared runner. */
const RECONCILIATION_CLEANUP_JOB = 'reconciliation-cleanup';
const ARCHIVED_BLOB_RETENTION_JOB = 'archived-workspace-blob-retention';

class ReconciliationService {
  private _workspace: ReconciliationWorkspaceBridge | null = null;
  private _terminal: ReconciliationTerminalBridge | null = null;
  /** The signal of the run currently executing; see `isShuttingDown`. */
  private runSignal: AbortSignal | null = null;
  /** Whether the service itself has been stopped, independent of any run. */
  private stopped = false;
  /**
   * Startup initialization of NEW workspaces, running in the background so it
   * cannot hold back backend readiness. Periodic runs wait for it before
   * querying, and `stopPeriodicCleanup` drains it.
   */
  private startupInitialization: Promise<void> | null = null;

  constructor() {
    jobRunner.register({
      name: RECONCILIATION_CLEANUP_JOB,
      intervalMs: SERVICE_INTERVAL_MS.reconciliationCleanup,
      run: async (signal) => {
        this.runSignal = signal;
        try {
          await this.runPeriodicReconciliation();
        } finally {
          // Scoped to this run; see the note in `scheduler.service.ts`.
          this.runSignal = null;
        }
      },
    });
    // Drains attachments and setup logs that ARCHIVED workspaces kept from
    // before archive released them, or that a backup import brought back.
    jobRunner.register({
      name: ARCHIVED_BLOB_RETENTION_JOB,
      intervalMs: SERVICE_INTERVAL_MS.archivedWorkspaceBlobRetention,
      run: async (signal) => {
        const result = await this.workspace.releaseArchivedBlobs(signal);
        if (result.released > 0) {
          logger.info('Released archived workspace attachments and setup logs', { ...result });
        }
      },
    });
  }

  /**
   * The service's own stopped state, or an abort on the run in flight. See the
   * equivalent in `scheduler.service.ts` for why both are needed: `cleanupOrphans`
   * is called directly at startup and must not reach Prisma after shutdown has
   * disconnected it, while the signal is what lets a run already underway stop
   * between steps.
   */
  private get isShuttingDown(): boolean {
    return this.stopped || (this.runSignal?.aborted ?? false);
  }

  configure(bridges: {
    workspace: ReconciliationWorkspaceBridge;
    terminal: ReconciliationTerminalBridge;
  }): void {
    this._workspace = bridges.workspace;
    this._terminal = bridges.terminal;
  }

  private get terminal(): ReconciliationTerminalBridge {
    if (!this._terminal) {
      throw new Error(
        'ReconciliationService: terminal bridge not configured. Call configure() first.'
      );
    }
    return this._terminal;
  }

  private get workspace(): ReconciliationWorkspaceBridge {
    if (!this._workspace) {
      throw new Error('ReconciliationService: bridges not configured. Call configure() first.');
    }
    return this._workspace;
  }

  /**
   * Main reconciliation - just ensures workspaces have worktrees
   */
  async reconcile(): Promise<void> {
    await this.reconcileWorkspaces();
  }

  /**
   * Start periodic reconciliation and orphan cleanup.
   */
  startPeriodicCleanup(): void {
    this.stopped = false;
    jobRunner.start(RECONCILIATION_CLEANUP_JOB);
    jobRunner.start(ARCHIVED_BLOB_RETENTION_JOB);
  }

  /**
   * Stop periodic reconciliation and wait for any in-flight run, including
   * background startup initialization, to complete
   */
  async stopPeriodicCleanup(): Promise<void> {
    this.stopped = true;
    await Promise.all([
      jobRunner.stop(RECONCILIATION_CLEANUP_JOB),
      jobRunner.stop(ARCHIVED_BLOB_RETENTION_JOB),
    ]);
    await this.startupInitialization;
  }

  /**
   * Startup repair that must precede readiness: mark stale PROVISIONING
   * workspaces FAILED. NEW workspaces are left for
   * `startNewWorkspaceInitialization`.
   */
  async recoverStaleProvisioningWorkspaces(): Promise<void> {
    const workspaces = await this.workspace.findNeedingWorktree();
    for (const workspace of workspaces) {
      if (this.isShuttingDown) {
        logger.debug('Stopping stale provisioning recovery - shutdown in progress');
        return;
      }
      if (workspace.status === 'PROVISIONING') {
        await this.recoverStaleProvisioningWorkspace(workspace);
      }
    }
  }

  /**
   * Start initializing NEW workspaces left by a prior process (quit or crash
   * before provisioning began, or a retry reset) without waiting for it.
   * Provisioning runs git, the startup script (minutes) and the default agent
   * session, so awaiting it would hold the backend unready. Workspaces are
   * initialized one at a time, as reconciliation always has; failures are
   * logged and leave the workspace in whatever state initialization settled.
   */
  startNewWorkspaceInitialization(): void {
    if (this.isShuttingDown || this.startupInitialization !== null) {
      return;
    }
    const initialization = this.initializeNewWorkspaces()
      .catch((error: unknown) => {
        logger.error('Failed to initialize NEW workspaces on startup', toError(error));
      })
      .finally(() => {
        if (this.startupInitialization === initialization) {
          this.startupInitialization = null;
        }
      });
    this.startupInitialization = initialization;
  }

  private async initializeNewWorkspaces(): Promise<void> {
    const workspaces = await this.workspace.findNeedingWorktree();
    for (const workspace of workspaces) {
      if (this.isShuttingDown) {
        logger.debug('Stopping startup workspace initialization - shutdown in progress');
        return;
      }
      if (workspace.status !== 'PROVISIONING') {
        await this.initializeNewWorkspace(workspace);
      }
    }
  }

  private async runPeriodicReconciliation(): Promise<void> {
    let reconciliationError: unknown;
    let reconciliationFailed = false;

    // Never initialize a workspace the startup pass still owns.
    await this.startupInitialization;

    try {
      await this.reconcile();
    } catch (error) {
      reconciliationError = error;
      reconciliationFailed = true;
    }

    try {
      await this.cleanupOrphans();
    } catch (error) {
      if (reconciliationFailed) {
        logger.error('Periodic orphan cleanup failed after reconciliation failure', toError(error));
      } else {
        throw error;
      }
    }

    if (reconciliationFailed) {
      throw reconciliationError;
    }
  }

  /**
   * Initialize workspaces that need worktrees via the state machine.
   * Uses workspace bridge initialization to ensure proper state transitions
   * (NEW -> PROVISIONING -> READY/FAILED), factory-factory.json support,
   * and startup script handling.
   *
   * For stale PROVISIONING workspaces (stuck due to server crash), marks
   * them as FAILED so users can manually retry via the UI — unless
   * `initScriptPid` is set and the referenced process is still running,
   * in which case the workspace is skipped (init is genuinely in progress).
   */
  private async reconcileWorkspaces(): Promise<void> {
    const workspacesNeedingWorktree = await this.workspace.findNeedingWorktree();

    for (const workspace of workspacesNeedingWorktree) {
      if (this.isShuttingDown) {
        logger.debug('Stopping reconciliation - shutdown in progress');
        return;
      }

      if (workspace.status === 'PROVISIONING') {
        await this.recoverStaleProvisioningWorkspace(workspace);
      } else {
        await this.initializeNewWorkspace(workspace);
      }
    }
  }

  private async recoverStaleProvisioningWorkspace(
    workspace: WorkspaceNeedingWorktree
  ): Promise<void> {
    if (workspace.initScriptPid && (await isProcessRunning(workspace.initScriptPid))) {
      logger.info('Skipping stale provisioning workspace with running init script', {
        workspaceId: workspace.id,
        initStartedAt: workspace.initStartedAt,
        initScriptPid: workspace.initScriptPid,
      });
      return;
    }

    try {
      const recovered = await this.workspace.recoverStaleProvisioningWorkspace(
        workspace.id,
        'Provisioning timed out. This may indicate a server restart during initialization. Please retry.'
      );
      if (recovered) {
        logger.warn('Marked stale provisioning workspace as failed', {
          workspaceId: workspace.id,
          initStartedAt: workspace.initStartedAt,
        });
      }
    } catch (error) {
      logger.error('Failed to recover stale provisioning workspace', toError(error), {
        workspaceId: workspace.id,
      });
    }
  }

  private async initializeNewWorkspace(workspace: WorkspaceNeedingWorktree): Promise<void> {
    if (this.workspace.isInitializationPending(workspace.id)) {
      logger.debug('Skipping NEW workspace with an initialization already queued', {
        workspaceId: workspace.id,
      });
      return;
    }
    try {
      await this.workspace.initializeWorktree(workspace.id, {
        branchName: workspace.branchName ?? undefined,
      });
      logger.info('Initialized workspace via reconciliation', {
        workspaceId: workspace.id,
      });
    } catch (error) {
      logger.error('Failed to initialize workspace', toError(error), {
        workspaceId: workspace.id,
      });
    }
  }

  /** Cleanup orphaned terminal processes on startup. */
  async cleanupOrphans(): Promise<void> {
    // Bail early if shutdown has started to avoid accessing prisma after disconnect
    if (this.isShuttingDown) {
      logger.debug('Skipping orphan cleanup - shutdown in progress');
      return;
    }

    // Terminal sessions are still PID-tracked and may become orphaned.
    const recoveredCount = await this.terminal.recoverOrphanedSessions();
    if (recoveredCount > 0) {
      logger.info('Marked orphaned terminal sessions as idle', {
        recoveredCount,
      });
    }
  }
}

export const reconciliationService = new ReconciliationService();
