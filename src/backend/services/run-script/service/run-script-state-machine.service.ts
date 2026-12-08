/**
 * Run Script State Machine Service
 *
 * Manages run script status transitions with validation.
 * Ensures only valid state transitions occur and provides
 * single-writer ownership of run script lifecycle.
 *
 * State Diagram:
 *   IDLE -> STARTING (start requested)
 *   STARTING -> RUNNING (process spawned successfully)
 *   STARTING -> COMPLETED (process exited with code 0 before markRunning)
 *   STARTING -> FAILED (spawn error)
 *   RUNNING -> STOPPING (stop requested)
 *   RUNNING -> COMPLETED (process exited with code 0)
 *   RUNNING -> FAILED (process exited with non-zero code or error)
 *   STOPPING -> IDLE (cleanup complete)
 *   COMPLETED -> IDLE (user acknowledgment or restart)
 *   FAILED -> IDLE (user acknowledgment or restart)
 */

import { EventEmitter } from 'node:events';
import { createLogger } from '@/backend/services/logger.service';
import {
  type RunScriptExecutionState,
  type RunScriptExecutionUpdate,
  workspaceRunScriptService,
} from '@/backend/services/workspace';
import type { RunScriptStatus } from '@/shared/core';

const logger = createLogger('run-script-state-machine');

/**
 * Valid state transitions for run script status.
 */
const VALID_TRANSITIONS: Record<RunScriptStatus, RunScriptStatus[]> = {
  IDLE: ['STARTING'],
  STARTING: ['RUNNING', 'COMPLETED', 'FAILED', 'STOPPING'],
  RUNNING: ['STOPPING', 'COMPLETED', 'FAILED'],
  STOPPING: ['IDLE'],
  COMPLETED: ['IDLE', 'STARTING'],
  FAILED: ['IDLE', 'STARTING'],
};

/**
 * Error thrown when an invalid state transition is attempted.
 */
export class RunScriptStateMachineError extends Error {
  constructor(
    public readonly workspaceId: string,
    public readonly fromStatus: RunScriptStatus,
    public readonly toStatus: RunScriptStatus,
    message?: string
  ) {
    super(
      message ??
        `Invalid run script state transition: ${fromStatus} \u2192 ${toStatus} (workspace: ${workspaceId})`
    );
    this.name = 'RunScriptStateMachineError';
  }
}

export const RUN_SCRIPT_STATUS_CHANGED = 'run_script_status_changed' as const;

export interface RunScriptStatusChangedEvent {
  workspaceId: string;
  fromStatus: RunScriptStatus;
  toStatus: RunScriptStatus;
}

export interface TransitionOptions {
  /** Process ID to set (for STARTING -> RUNNING transition) */
  pid?: number;
  /** Port to set (for STARTING -> RUNNING transition) */
  port?: number;
  /** Started timestamp (for STARTING -> RUNNING transition) */
  startedAt?: Date;
}

class RunScriptStateMachineService extends EventEmitter {
  /**
   * Check if a state transition is valid.
   */
  isValidTransition(from: RunScriptStatus, to: RunScriptStatus): boolean {
    return VALID_TRANSITIONS[from].includes(to);
  }

  /**
   * Transition a workspace's run script to a new status with validation.
   *
   * @throws RunScriptStateMachineError if the transition is invalid
   */
  async transition(
    workspaceId: string,
    targetStatus: RunScriptStatus,
    options?: TransitionOptions
  ): Promise<RunScriptExecutionState> {
    // First read to validate the transition and get current status for logging
    const workspace = await workspaceRunScriptService.findExecutionState(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    const currentStatus = workspace.runScriptStatus;

    if (!this.isValidTransition(currentStatus, targetStatus)) {
      throw new RunScriptStateMachineError(workspaceId, currentStatus, targetStatus);
    }

    const updateData: RunScriptExecutionUpdate = {
      runScriptStatus: targetStatus,
    };

    // Apply transition-specific updates
    switch (targetStatus) {
      case 'STARTING':
        // Clear previous state when starting
        updateData.runScriptPid = null;
        updateData.runScriptPort = null;
        updateData.runScriptStartedAt = null;
        break;

      case 'RUNNING':
        // Set process details when running
        if (options?.pid !== undefined) {
          updateData.runScriptPid = options.pid;
        }
        if (options?.port !== undefined) {
          updateData.runScriptPort = options.port;
        }
        // Always set startedAt when transitioning to RUNNING
        updateData.runScriptStartedAt = options?.startedAt ?? new Date();
        break;

      case 'IDLE':
      case 'COMPLETED':
      case 'FAILED':
        // Clear process details when stopped/completed/failed
        updateData.runScriptPid = null;
        updateData.runScriptPort = null;
        updateData.runScriptStartedAt = null;
        break;

      case 'STOPPING':
        // Keep process details during stopping
        break;
    }

    // Atomic compare-and-swap: only update if status hasn't changed since we read it.
    // This prevents two concurrent callers from both passing validation and racing to write.
    const result = await workspaceRunScriptService.transitionStatusIfCurrent(
      workspaceId,
      currentStatus,
      updateData
    );

    if (result.count === 0) {
      // Status changed between read and write -- refetch to report the actual conflict
      const refreshed = await workspaceRunScriptService.findExecutionState(workspaceId);
      throw new RunScriptStateMachineError(
        workspaceId,
        refreshed?.runScriptStatus ?? currentStatus,
        targetStatus,
        `Concurrent state change detected: status was ${currentStatus}, now ${refreshed?.runScriptStatus ?? 'unknown'} (target: ${targetStatus})`
      );
    }

    logger.debug('Run script status transitioned', {
      workspaceId,
      from: currentStatus,
      to: targetStatus,
    });

    // Fetch and return the updated workspace (updateMany doesn't return the record)
    const updated = await workspaceRunScriptService.getExecutionStateOrThrow(workspaceId);

    this.emit(RUN_SCRIPT_STATUS_CHANGED, {
      workspaceId,
      fromStatus: currentStatus,
      toStatus: targetStatus,
    } satisfies RunScriptStatusChangedEvent);

    return updated;
  }

  /**
   * Start the run script (transition to STARTING).
   * Verifies the process isn't stale before transitioning.
   * Returns null (instead of throwing) if already RUNNING.
   */
  async start(workspaceId: string): Promise<RunScriptExecutionState | null> {
    // Verify + transition atomically: check for stale processes first
    const status = await this.verifyRunning(workspaceId);
    if (status === 'RUNNING') {
      return null; // Already running -- caller should return friendly message
    }
    return await this.transition(workspaceId, 'STARTING');
  }

  /**
   * Mark run script as running (transition to RUNNING).
   * Must be called from STARTING state after process spawns successfully.
   */
  async markRunning(
    workspaceId: string,
    options: Required<Pick<TransitionOptions, 'pid'>> & Pick<TransitionOptions, 'port'>
  ): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'RUNNING', {
      ...options,
      startedAt: new Date(),
    });
  }

  /**
   * Begin stopping the run script (transition to STOPPING).
   * Must be called from RUNNING state when stop is requested.
   */
  async beginStopping(workspaceId: string): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'STOPPING');
  }

  /**
   * Complete stopping and return to IDLE.
   * Must be called from STOPPING state after cleanup is complete.
   */
  async completeStopping(workspaceId: string): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'IDLE');
  }

  /**
   * Mark run script as completed (process exited with code 0).
   * Must be called from RUNNING state.
   */
  async markCompleted(workspaceId: string): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'COMPLETED');
  }

  /**
   * Mark run script as failed.
   * Can be called from STARTING (spawn error) or RUNNING (process error/non-zero exit).
   */
  async markFailed(workspaceId: string): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'FAILED');
  }

  /**
   * Reset to IDLE state.
   * Can be called from COMPLETED or FAILED states.
   */
  async reset(workspaceId: string): Promise<RunScriptExecutionState> {
    return await this.transition(workspaceId, 'IDLE');
  }

  /**
   * Recover run-script states left by a server crash or restart, once at
   * startup. STARTING and STOPPING workspaces reset to IDLE. A RUNNING row
   * whose pid no longer exists becomes FAILED through `verifyRunning`, so a
   * dev server a crash already took down no longer counts as a background
   * process; one still alive stays RUNNING with its pid, the only handle on it.
   * Every change emits a status-changed event so the UI reflects it.
   */
  async recoverStaleStates(): Promise<void> {
    const recovered = await workspaceRunScriptService.recoverStaleStatuses();

    if (recovered.length > 0) {
      logger.info('Recovered stale run script states on startup', { count: recovered.length });
    }

    for (const { id, runScriptStatus: fromStatus } of recovered) {
      logger.info('Reset stale run script state to IDLE', { workspaceId: id, fromStatus });
      this.emit(RUN_SCRIPT_STATUS_CHANGED, {
        workspaceId: id,
        fromStatus,
        toStatus: 'IDLE',
      } satisfies RunScriptStatusChangedEvent);
    }

    for (const workspaceId of await workspaceRunScriptService.findRunningWorkspaceIds()) {
      try {
        await this.recoverRunning(workspaceId);
      } catch (error) {
        logger.warn('Failed to verify a running run script on startup', { workspaceId, error });
      }
    }
  }

  /**
   * A RUNNING row from before this start: probe its pid, and fail one with no
   * pid, which names no process this backend or any other can reach.
   */
  private async recoverRunning(workspaceId: string): Promise<void> {
    const state = await workspaceRunScriptService.findExecutionState(workspaceId);
    if (state?.runScriptStatus !== 'RUNNING') {
      return;
    }
    if (state.runScriptPid) {
      await this.verifyRunning(workspaceId);
      return;
    }
    logger.warn('Detected a running run script without a pid on startup, marking as failed', {
      workspaceId,
    });
    await this.markFailed(workspaceId);
  }

  /**
   * Check current status and verify process is still running.
   * Updates status to FAILED if process is stale.
   *
   * @returns Current status (possibly updated)
   */
  async verifyRunning(workspaceId: string): Promise<RunScriptStatus> {
    const workspace = await workspaceRunScriptService.findExecutionState(workspaceId);

    if (!workspace) {
      throw new Error(`Workspace not found: ${workspaceId}`);
    }

    // Only verify if status says RUNNING
    if (workspace.runScriptStatus === 'RUNNING' && workspace.runScriptPid) {
      try {
        // Check if process exists (signal 0 doesn't kill, just checks)
        process.kill(workspace.runScriptPid, 0);
        // Process exists
        return 'RUNNING';
      } catch {
        // Process doesn't exist, mark as failed
        logger.warn('Detected stale run script process, marking as failed', {
          workspaceId,
          pid: workspace.runScriptPid,
        });
        try {
          await this.markFailed(workspaceId);
          return 'FAILED';
        } catch (stateError) {
          // Race condition: exit handler already transitioned state
          logger.debug('Failed to mark as FAILED (likely already transitioned)', {
            workspaceId,
            error: stateError,
          });
          // Refetch to get current state
          const updated = await workspaceRunScriptService.findExecutionState(workspaceId);
          return updated?.runScriptStatus ?? workspace.runScriptStatus;
        }
      }
    }

    return workspace.runScriptStatus;
  }
}

export const runScriptStateMachine = new RunScriptStateMachineService();
