import type {
  CIStatus,
  KanbanColumn,
  PRState,
  RatchetState,
  WorkspaceStatus,
  WorkspaceSidebarStatus,
} from '@/shared/core';
import { kanbanColumnForStatusReason } from '@/shared/kanban-column-projection';
import type { PRMonitoringProjection } from '@/shared/pr-monitoring';
import type { WorkspaceCiObservation, WorkspaceFlowPhase } from '@/shared/workspace-flow-state';
import type { WorkspacePRSummary } from '@/shared/workspace-pr-summary';
import {
  deriveWorkspaceStatusReason,
  type WorkspacePendingRequestType,
  type WorkspaceStatusGitStats,
  type WorkspaceStatusReason,
} from '@/shared/workspace-status-reason';

export interface WorkspaceDerivedFlowState {
  phase: WorkspaceFlowPhase;
  ciObservation: WorkspaceCiObservation;
  shouldAnimateRatchetButton: boolean;
}

export interface WorkspaceDerivedStateInput {
  lifecycle: WorkspaceStatus;
  /** The persisted pre-removal checkpoint. */
  archiveIncomplete: boolean;
  /** Snapshot-only provisioning queue position; HTTP reads leave it absent. */
  initQueuePosition?: number | null;
  prSummary?: WorkspacePRSummary;
  prUrl: string | null;
  prState: PRState;
  prCiStatus: CIStatus;
  ratchetState: RatchetState;
  hasHadSessions: boolean;
  sessionIsWorking: boolean;
  /** Every active chat has finished its prompt and is running only background jobs. */
  onlyBackgroundWork?: boolean;
  inferredAction?: string | null;
  pendingRequestType: WorkspacePendingRequestType | null;
  hasSessionRuntimeError?: boolean;
  isSessionStarting: boolean;
  ratchetEnabled: boolean;
  hasMergeConflict: boolean;
  dispatchStalled: boolean;
  prMonitoring?: PRMonitoringProjection;
  /** Agent background tasks or a live dev server; see `WorkspaceStatusReasonInput`. */
  hasBackgroundProcesses: boolean;
  /** Cached Git stats only; a read path must never spawn `git` to fill this. */
  gitStats?: WorkspaceStatusGitStats | null;
  flowState: WorkspaceDerivedFlowState;
}

export interface WorkspaceDerivedStateFns {
  deriveSidebarStatus: (input: {
    isWorking: boolean;
    prSummary?: WorkspacePRSummary;
    prUrl: string | null;
    prState: PRState | null;
    prCiStatus: CIStatus | null;
    ratchetState: RatchetState | null;
  }) => WorkspaceSidebarStatus;
}

export interface WorkspaceDerivedState {
  isWorking: boolean;
  sidebarStatus: WorkspaceSidebarStatus;
  kanbanColumn: KanbanColumn | null;
  flowPhase: WorkspaceFlowPhase;
  ciObservation: WorkspaceCiObservation;
  ratchetButtonAnimated: boolean;
  statusReason: WorkspaceStatusReason;
}

export function assembleWorkspaceDerivedState(
  input: WorkspaceDerivedStateInput,
  fns: WorkspaceDerivedStateFns
): WorkspaceDerivedState {
  // Preserve the provider signal even while a prompt waits for input.
  const isWorking = input.sessionIsWorking;

  // The reason is computed first and the column read off it, so there is no
  // path that reaches a column without going through a reason.
  const statusReason = deriveWorkspaceStatusReason({
    lifecycle: input.lifecycle,
    archiveIncomplete: input.archiveIncomplete,
    initQueuePosition: input.initQueuePosition,
    hasHadSessions: input.hasHadSessions,
    isWorking,
    isSessionStarting: input.isSessionStarting,
    pendingRequestType: input.pendingRequestType,
    onlyBackgroundWork: input.onlyBackgroundWork,
    inferredAction: input.inferredAction,
    hasSessionRuntimeError: input.hasSessionRuntimeError,
    flowPhase: input.flowState.phase,
    ciObservation: input.flowState.ciObservation,
    prState: input.prState,
    prCiStatus: input.prCiStatus,
    ratchetState: input.ratchetState,
    ratchetEnabled: input.ratchetEnabled,
    hasMergeConflict: input.hasMergeConflict,
    dispatchStalled: input.dispatchStalled,
    prMonitoring: input.prMonitoring,
    hasBackgroundProcesses: input.hasBackgroundProcesses,
    gitStats: input.gitStats,
    hasPrHistory: (input.prSummary?.totalCount ?? 0) > 0 || input.prUrl !== null,
  });

  return {
    isWorking,
    sidebarStatus: fns.deriveSidebarStatus({
      isWorking,
      prSummary: input.prSummary,
      prUrl: input.prUrl,
      prState: input.prState,
      prCiStatus: input.prCiStatus,
      ratchetState: input.ratchetState,
    }),
    kanbanColumn: kanbanColumnForStatusReason(statusReason.code),
    flowPhase: input.flowState.phase,
    ciObservation: input.flowState.ciObservation,
    ratchetButtonAnimated: input.flowState.shouldAnimateRatchetButton,
    statusReason,
  };
}
