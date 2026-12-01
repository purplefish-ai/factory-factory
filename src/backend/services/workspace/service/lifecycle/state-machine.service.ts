import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
/**
 * Workspace State Machine Service
 *
 * Manages workspace status transitions with validation.
 * Ensures only valid state transitions occur and handles
 * transition-specific side effects.
 *
 * State Diagram:
 *   NEW → PROVISIONING (initialization starts)
 *   PROVISIONING → READY (success, with optional warning message)
 *   PROVISIONING → FAILED (error)
 *   FAILED → PROVISIONING (retry startup script, with count check)
 *   FAILED → NEW (retry from scratch when worktree creation failed)
 *   READY → PROVISIONING (retry setup script when workspace is READY+warning)
 *   READY → ARCHIVING → ARCHIVED
 *   FAILED → ARCHIVING → ARCHIVED
 *   ARCHIVING → READY/FAILED (rollback before worktree removal starts)
 *   ARCHIVING → FAILED (archive incomplete once removal has started; only
 *     ARCHIVING may follow, so setup retries refuse it)
 */
import { toError } from '@/backend/lib/error-utils';
import { createLogger } from '@/backend/services/logger.service';
import { workspaceAccessor } from '@/backend/services/workspace/resources/workspace.accessor';
import type { WorkspaceStatus } from '@/shared/core';
import type { WorkspaceInitGuard } from '@/shared/workspace-init-retry';
import type { Prisma, Workspace } from '@prisma-gen/client';

const logger = createLogger('workspace-state-machine');

/**
 * Valid state transitions for workspace status.
 */
const VALID_TRANSITIONS: Record<WorkspaceStatus, WorkspaceStatus[]> = {
  NEW: ['PROVISIONING'],
  PROVISIONING: ['READY', 'FAILED'],
  READY: ['ARCHIVING', 'PROVISIONING'],
  FAILED: ['PROVISIONING', 'NEW', 'ARCHIVING'],
  ARCHIVING: ['READY', 'FAILED', 'ARCHIVED'],
  ARCHIVED: [],
};

/**
 * Error thrown when an invalid state transition is attempted.
 */
export class WorkspaceStateMachineError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly fromStatus: WorkspaceStatus,
    public readonly toStatus: WorkspaceStatus,
    message?: string
  ) {
    super(
      message ??
        `Invalid workspace state transition: ${fromStatus} → ${toStatus} (workspace: ${workspaceId})`
    );
    this.name = 'WorkspaceStateMachineError';
  }
}

async function findRetryLimitWorkspaceOrThrowCasError(
  workspaceId: string,
  fromStatus: WorkspaceStatus,
  toStatus: WorkspaceStatus,
  maxRetries: number
): Promise<Workspace> {
  const workspace = await workspaceAccessor.findRawById(workspaceId);

  if (!workspace || workspace.status !== fromStatus || workspace.initRetryCount < maxRetries) {
    throw new WorkspaceStateMachineError(
      workspaceId,
      fromStatus,
      toStatus,
      'Transition failed: status changed by another process'
    );
  }

  return workspace;
}

/** A partly removed worktree must not be set up again; only archiving may follow. */
function assertNotArchiveIncomplete(workspace: Workspace, toStatus: WorkspaceStatus): void {
  if (workspace.status === 'FAILED' && workspace.archiveIncomplete) {
    throw new WorkspaceStateMachineError(
      workspace.id,
      workspace.status,
      toStatus,
      'Cannot retry setup: the workspace archive did not finish. Archive it again to finish.'
    );
  }
}

export interface TransitionOptions {
  /** Required to settle ARCHIVING; a stale attempt cannot write its successor's row. */
  archiveAttemptId?: string;
  guard?: WorkspaceInitGuard;
  /** Worktree path to set (for READY transition) */
  worktreePath?: string;
  /** Branch name to set (for READY transition) */
  branchName?: string;
  /** Error message to set (for FAILED transition) */
  errorMessage?: string;
  /** Warning message to store in initErrorMessage on READY transition (non-fatal setup failure) */
  warningMessage?: string;
}

export const WORKSPACE_CREATED = 'workspace_created' as const;

/** Canonical row returned by the committed creation write, before session setup. */
export interface WorkspaceCreatedEvent {
  workspaceId: string;
  workspace: Workspace;
}

export const WORKSPACE_STATE_CHANGED = 'workspace_state_changed' as const;

export interface WorkspaceStateChangedEvent {
  workspaceId: string;
  fromStatus: WorkspaceStatus;
  toStatus: WorkspaceStatus;
  /**
   * The workspace row re-read after the transition committed, guaranteed to
   * still reflect toStatus. Carries fields co-updated with the status (e.g.
   * branchName) so consumers don't have to wait for the next reconciliation
   * pass. Emission is suppressed entirely when the re-read shows the row was
   * deleted or superseded by a later transition (which announces itself).
   */
  workspace: Workspace;
}

export interface StartProvisioningOptions {
  guard?: WorkspaceInitGuard;
  /** Maximum number of retries allowed (default 3) */
  maxRetries?: number;
}

type ArchivingSourceStatus = Extract<WorkspaceStatus, 'READY' | 'FAILED'>;

export interface StartArchivingResult {
  workspace: Workspace;
  previousStatus: ArchivingSourceStatus;
  attemptId: string;
}

function applyTransitionData(
  updateData: Prisma.WorkspaceUpdateManyMutationInput,
  currentStatus: WorkspaceStatus,
  targetStatus: WorkspaceStatus,
  now: Date,
  options?: TransitionOptions
): void {
  switch (targetStatus) {
    case 'PROVISIONING':
      updateData.initStartedAt = now;
      updateData.initErrorMessage = null;
      updateData.initScriptPid = null;
      break;

    case 'READY':
      // Mark init completion only for PROVISIONING -> READY,
      // not for ARCHIVING rollback transitions.
      if (currentStatus === 'PROVISIONING') {
        updateData.initCompletedAt = now;
        updateData.initScriptPid = null;
      }
      if (options?.worktreePath !== undefined) {
        updateData.worktreePath = options.worktreePath;
      }
      if (options?.branchName !== undefined) {
        updateData.branchName = options.branchName;
      }
      if (options?.warningMessage !== undefined) {
        updateData.initErrorMessage = options.warningMessage;
      }
      break;

    case 'FAILED':
      // Mark init completion only for PROVISIONING -> FAILED,
      // not for ARCHIVING rollback transitions.
      if (currentStatus === 'PROVISIONING') {
        updateData.initCompletedAt = now;
        updateData.initScriptPid = null;
      }
      if (options?.errorMessage !== undefined) {
        updateData.initErrorMessage = options.errorMessage;
      }
      break;
  }
}

class WorkspaceStateMachineService extends EventEmitter {
  /** Publish after commit without allowing a subscriber to fail persisted creation. */
  publishCreated(workspace: Workspace): void {
    const event: WorkspaceCreatedEvent = { workspaceId: workspace.id, workspace };
    for (const listener of this.rawListeners(WORKSPACE_CREATED)) {
      try {
        listener.call(this, event);
      } catch (error) {
        logger.error('Failed to publish committed workspace creation', toError(error), {
          workspaceId: workspace.id,
        });
      }
    }
  }

  /**
   * Check if a state transition is valid.
   */
  isValidTransition(from: WorkspaceStatus, to: WorkspaceStatus): boolean {
    return VALID_TRANSITIONS[from].includes(to);
  }

  /**
   * Emit WORKSPACE_STATE_CHANGED only when the re-read row still reflects the
   * committed transition. If the row is gone (deleted concurrently) or already
   * shows a later transition's status, this event is stale: the superseding
   * transition emits its own event with the newer state, and emitting here
   * could resurrect snapshot state that the newer event already cleared
   * (e.g. re-seeding a snapshot entry removed by an ARCHIVED event).
   */
  private emitStateChanged(
    workspaceId: string,
    fromStatus: WorkspaceStatus,
    toStatus: WorkspaceStatus,
    workspace: Workspace | null
  ): void {
    if (!workspace || workspace.status !== toStatus) {
      logger.debug('Suppressing superseded workspace_state_changed emit', {
        workspaceId,
        fromStatus,
        toStatus,
        rereadStatus: workspace?.status ?? null,
      });
      return;
    }

    this.emit(WORKSPACE_STATE_CHANGED, {
      workspaceId,
      fromStatus,
      toStatus,
      workspace,
    } satisfies WorkspaceStateChangedEvent);
  }

  /**
   * Transition a workspace to a new status with validation.
   * Uses compare-and-swap to prevent race conditions.
   *
   * @throws WorkspaceStateMachineError if the transition is invalid or status changed
   */
  async transition(
    workspaceId: string,
    targetStatus: WorkspaceStatus,
    options?: TransitionOptions
  ): Promise<Workspace> {
    if (targetStatus === 'ARCHIVING') {
      return (await this.startArchivingWithSourceStatus(workspaceId)).workspace;
    }
    if (options?.archiveAttemptId) {
      if (!this.isValidTransition('ARCHIVING', targetStatus)) {
        throw new WorkspaceStateMachineError(workspaceId, 'ARCHIVING', targetStatus);
      }
      const updated = await workspaceAccessor.transitionArchiveWithCas(
        workspaceId,
        'ARCHIVING',
        options.archiveAttemptId,
        {
          status: targetStatus,
          archiveAttemptId: null,
          ...(targetStatus === 'ARCHIVED' && { archiveIncomplete: false }),
          ...(options.errorMessage !== undefined && { initErrorMessage: options.errorMessage }),
        }
      );
      if (!updated) {
        throw new WorkspaceStateMachineError(
          workspaceId,
          'ARCHIVING',
          targetStatus,
          'Archive attempt lost ownership'
        );
      }
      this.emitStateChanged(workspaceId, 'ARCHIVING', targetStatus, updated);
      return updated;
    }
    const workspace = await workspaceAccessor.findRawById(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    const currentStatus = workspace.status;

    if (currentStatus === 'ARCHIVING' || !this.isValidTransition(currentStatus, targetStatus)) {
      throw new WorkspaceStateMachineError(workspaceId, currentStatus, targetStatus);
    }

    const now = new Date();
    const updateData: Prisma.WorkspaceUpdateManyMutationInput = {
      status: targetStatus,
    };

    if (currentStatus === 'FAILED') {
      assertNotArchiveIncomplete(workspace, targetStatus);
    }

    // Apply transition-specific updates
    applyTransitionData(updateData, currentStatus, targetStatus, now, options);

    // Use compare-and-swap to prevent race conditions
    const result = await workspaceAccessor.transitionWithCas(
      workspaceId,
      currentStatus,
      updateData,
      options?.guard
    );

    if (result.count === 0) {
      throw new WorkspaceStateMachineError(
        workspaceId,
        currentStatus,
        targetStatus,
        'Transition failed: status changed by another process'
      );
    }

    // Re-read workspace after successful CAS update
    const updated = await workspaceAccessor.findRawByIdOrThrow(workspaceId);

    await options?.guard?.check();
    options?.guard?.assertCurrent();
    this.emitStateChanged(workspaceId, currentStatus, targetStatus, updated);

    logger.debug('Workspace status transitioned', {
      workspaceId,
      from: currentStatus,
      to: targetStatus,
    });

    return updated;
  }

  /**
   * Start provisioning for a workspace.
   * Handles both initial NEW → PROVISIONING and retry FAILED → PROVISIONING transitions.
   * For retries, atomically increments the retry count and enforces max retries.
   *
   * @returns The updated workspace, or null if max retries exceeded
   */
  async startProvisioning(
    workspaceId: string,
    options?: StartProvisioningOptions
  ): Promise<Workspace | null> {
    const maxRetries = options?.maxRetries ?? 3;

    const workspace = await workspaceAccessor.findRawById(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    const currentStatus = workspace.status;

    // NEW → PROVISIONING (initial provisioning)
    if (currentStatus === 'NEW') {
      return this.transition(workspaceId, 'PROVISIONING', { guard: options?.guard });
    }

    // FAILED → PROVISIONING (retry)
    if (currentStatus === 'FAILED') {
      assertNotArchiveIncomplete(workspace, 'PROVISIONING');
      // Use atomic conditional update to check retry count
      const result = await workspaceAccessor.startProvisioningRetryIfAllowed(
        workspaceId,
        maxRetries,
        options?.guard
      );

      if (result.count === 0) {
        const retryLimitWorkspace = await findRetryLimitWorkspaceOrThrowCasError(
          workspaceId,
          'FAILED',
          'PROVISIONING',
          maxRetries
        );

        logger.warn('Max retries exceeded for workspace', {
          workspaceId,
          maxRetries,
          currentRetryCount: retryLimitWorkspace.initRetryCount,
        });
        return null; // Max retries exceeded
      }

      const updated = await workspaceAccessor.findRawById(workspaceId);

      await options?.guard?.check();
      options?.guard?.assertCurrent();
      this.emitStateChanged(workspaceId, 'FAILED', 'PROVISIONING', updated);

      logger.debug('Workspace retry started', {
        workspaceId,
        retryCount: updated?.initRetryCount,
      });

      return updated;
    }

    // Invalid starting state
    throw new WorkspaceStateMachineError(
      workspaceId,
      currentStatus,
      'PROVISIONING',
      `Cannot start provisioning from status: ${currentStatus}`
    );
  }

  /**
   * Mark workspace as ready (successful initialization).
   */
  markReady(
    workspaceId: string,
    options?: Pick<TransitionOptions, 'worktreePath' | 'branchName' | 'guard'>
  ): Promise<Workspace> {
    return this.transition(workspaceId, 'READY', options);
  }

  /**
   * Mark workspace as failed (initialization error).
   */
  markFailed(
    workspaceId: string,
    errorMessage?: string,
    guard?: WorkspaceInitGuard
  ): Promise<Workspace> {
    return this.transition(workspaceId, 'FAILED', { errorMessage, guard });
  }

  /**
   * Mark a workspace as archiving.
   * Can only begin archiving from READY or FAILED status.
   */
  async startArchivingWithSourceStatus(workspaceId: string): Promise<StartArchivingResult> {
    const workspace = await workspaceAccessor.findRawById(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    const currentStatus = workspace.status;

    if (!(currentStatus === 'READY' || currentStatus === 'FAILED')) {
      throw new WorkspaceStateMachineError(
        workspaceId,
        currentStatus,
        'ARCHIVING',
        `Cannot start archiving from status: ${currentStatus}`
      );
    }

    const attemptId = randomUUID();
    const updated = await workspaceAccessor.transitionArchiveWithCas(
      workspaceId,
      currentStatus,
      null,
      {
        status: 'ARCHIVING',
        archiveAttemptId: attemptId,
      }
    );

    if (!updated) {
      throw new WorkspaceStateMachineError(
        workspaceId,
        currentStatus,
        'ARCHIVING',
        'Transition failed: status changed by another process'
      );
    }

    this.emitStateChanged(workspaceId, currentStatus, 'ARCHIVING', updated);

    logger.debug('Workspace status transitioned', {
      workspaceId,
      from: currentStatus,
      to: 'ARCHIVING',
    });

    return {
      workspace: updated,
      previousStatus: currentStatus,
      attemptId,
    };
  }

  /**
   * Mark an archiving workspace as fully archived.
   */
  markArchived(workspaceId: string, archiveAttemptId: string): Promise<Workspace> {
    return this.transition(workspaceId, 'ARCHIVED', { archiveAttemptId });
  }

  /**
   * Mark workspace as ready with a non-fatal setup script warning.
   * Workspace is fully usable; the warning is surfaced as a dismissable banner.
   */
  markReadyWithWarning(
    workspaceId: string,
    warningMessage: string,
    guard?: WorkspaceInitGuard
  ): Promise<Workspace> {
    return this.transition(workspaceId, 'READY', { warningMessage, guard });
  }

  /**
   * Start provisioning from READY+warning state (retry setup script).
   * Atomically increments retry count and enforces max retries.
   *
   * @returns The updated workspace, or null if max retries exceeded
   */
  async startProvisioningFromReady(
    workspaceId: string,
    maxRetries = 3,
    guard?: WorkspaceInitGuard
  ): Promise<Workspace | null> {
    const workspace = await workspaceAccessor.findRawById(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    if (workspace.status !== 'READY') {
      throw new WorkspaceStateMachineError(
        workspaceId,
        workspace.status,
        'PROVISIONING',
        'startProvisioningFromReady can only be called from READY status'
      );
    }

    const result = await workspaceAccessor.startProvisioningFromReadyIfAllowed(
      workspaceId,
      maxRetries,
      guard
    );

    if (result.count === 0) {
      const retryLimitWorkspace = await findRetryLimitWorkspaceOrThrowCasError(
        workspaceId,
        'READY',
        'PROVISIONING',
        maxRetries
      );

      logger.warn('Max retries exceeded for workspace setup script retry', {
        workspaceId,
        maxRetries,
        currentRetryCount: retryLimitWorkspace.initRetryCount,
      });
      return null;
    }

    const updated = await workspaceAccessor.findRawById(workspaceId);

    await guard?.check();
    guard?.assertCurrent();
    this.emitStateChanged(workspaceId, 'READY', 'PROVISIONING', updated);

    logger.debug('Workspace setup script retry started from READY+warning', {
      workspaceId,
      retryCount: updated?.initRetryCount,
    });

    return updated;
  }

  /**
   * Reset a failed workspace back to NEW state for retry.
   * Used when worktree creation itself failed (not just startup script).
   * Increments retry count to enforce max retries.
   */
  async resetToNew(
    workspaceId: string,
    maxRetries = 3,
    guard?: WorkspaceInitGuard
  ): Promise<Workspace | null> {
    const workspace = await workspaceAccessor.findRawById(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    if (workspace.status !== 'FAILED') {
      throw new WorkspaceStateMachineError(
        workspaceId,
        workspace.status,
        'NEW',
        'Can only reset to NEW from FAILED status'
      );
    }
    assertNotArchiveIncomplete(workspace, 'NEW');

    // Use atomic conditional update to check retry count
    const result = await workspaceAccessor.resetToNewIfAllowed(workspaceId, maxRetries, guard);

    if (result.count === 0) {
      const retryLimitWorkspace = await findRetryLimitWorkspaceOrThrowCasError(
        workspaceId,
        'FAILED',
        'NEW',
        maxRetries
      );

      logger.warn('Max retries exceeded for workspace reset', {
        workspaceId,
        maxRetries,
        currentRetryCount: retryLimitWorkspace.initRetryCount,
      });
      return null; // Max retries exceeded
    }

    const updated = await workspaceAccessor.findRawById(workspaceId);

    await guard?.check();
    guard?.assertCurrent();
    this.emitStateChanged(workspaceId, 'FAILED', 'NEW', updated);

    logger.debug('Workspace reset to NEW for retry', {
      workspaceId,
      retryCount: updated?.initRetryCount,
    });

    return updated;
  }
}

export const workspaceStateMachine = new WorkspaceStateMachineService();
