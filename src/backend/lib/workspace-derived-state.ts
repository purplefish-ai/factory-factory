import { createHash } from 'node:crypto';
import type {
  deriveWorkspaceSidebarStatus,
  KanbanColumn,
  WorkspaceStatus,
  WorkspaceSidebarStatus,
} from '@/shared/core';
import { kanbanColumnForStatusReason } from '@/shared/kanban-column-projection';
import type { PRMonitoringProjection } from '@/shared/pr-monitoring';
import {
  deriveWorkspaceFlowState,
  type WorkspaceCiObservation,
  type WorkspaceFlowPhase,
  type WorkspaceFlowStateInput,
} from '@/shared/workspace-flow-state';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import {
  deriveWorkspaceStatusReason,
  type WorkspacePendingRequestType,
  type WorkspaceStatusGitStats,
  type WorkspaceStatusReason,
  type WorkspaceStatusReasonInput,
} from '@/shared/workspace-status-reason';

export interface WorkspaceDerivedStateInput extends WorkspaceFlowStateInput {
  lifecycle: WorkspaceStatus;
  /** The persisted pre-removal checkpoint. */
  archiveIncomplete: boolean;
  /** Snapshot-only provisioning queue position; HTTP reads leave it absent. */
  initQueuePosition?: number | null;
  hasHadSessions: boolean;
  sessionIsWorking: boolean;
  /** Every active chat has finished its prompt and is running only background jobs. */
  onlyBackgroundWork?: boolean;
  inferredAction?: string | null;
  reply?: string;
  answersAwaitBackgroundWork?: boolean;
  delegatedMerge?: boolean;
  dismissedKeys?: string[];
  prs?: WorkspacePullRequest[];
  errorIdentity?: string[] | null;
  pendingRequestType: WorkspacePendingRequestType | null;
  hasSessionRuntimeError?: boolean;
  isSessionStarting: boolean;
  hasMergeConflict: boolean;
  dispatchStalled: boolean;
  prMonitoring?: PRMonitoringProjection;
  /** Agent background tasks or a live dev server; see `WorkspaceStatusReasonInput`. */
  hasBackgroundProcesses: boolean;
  /** Cached Git stats only; a read path must never spawn `git` to fill this. */
  gitStats?: (WorkspaceStatusGitStats & { additions?: number; deletions?: number }) | null;
}

export interface WorkspaceDerivedStateFns {
  deriveSidebarStatus: typeof deriveWorkspaceSidebarStatus;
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

// PR revisions and sync clocks advance even on unchanged polls. Use the
// event sequence and visible state so only new information reopens a row.
function attentionReason(
  input: WorkspaceDerivedStateInput,
  facts: WorkspaceStatusReasonInput
): WorkspaceStatusReason {
  const current = deriveWorkspaceStatusReason(facts);
  if (!current.needsUser || facts.pendingRequestType || facts.lifecycle !== 'READY') {
    return current;
  }
  // A turn can also have a diff or a review. One check clears both.
  const underlying =
    current.code === 'TURN_ACTION'
      ? deriveWorkspaceStatusReason({ ...facts, inferredAction: null })
      : current;
  if (!underlying.needsUser) {
    return current;
  }
  const evidence =
    underlying.code === 'UNMERGED_CHANGES'
      ? [
          input.gitStats?.total,
          input.gitStats?.hasUncommitted,
          input.gitStats?.additions,
          input.gitStats?.deletions,
        ]
      : underlying.code === 'SESSION_ERROR'
        ? input.errorIdentity
        : input.prs
            ?.filter((pr) => pr.state !== 'MERGED' && pr.state !== 'CLOSED')
            .map((pr) => [
              pr.id,
              pr.state,
              pr.reviewState,
              pr.ciStatus,
              pr.hasMergeConflict,
              pr.transitionSequence,
            ])
            .sort();
  // Scalar PR state alone cannot distinguish successive review events.
  if (!evidence?.length) {
    return current;
  }
  const dismissKey = createHash('sha256')
    .update(JSON.stringify([underlying.code, evidence]))
    .digest('hex');
  if (input.dismissedKeys?.includes(dismissKey)) {
    if (facts.inferredAction) {
      return {
        code: 'TURN_ACTION',
        label: facts.inferredAction,
        tone: 'attention',
        needsUser: true,
      };
    }
    return { code: 'IDLE', label: 'Marked done', tone: 'neutral', needsUser: false };
  }
  return { ...current, dismissKey };
}

export function assembleWorkspaceDerivedState(
  input: WorkspaceDerivedStateInput,
  fns: WorkspaceDerivedStateFns
): WorkspaceDerivedState {
  // Preserve the provider signal even while a prompt waits for input.
  const isWorking = input.sessionIsWorking;
  const flowState = deriveWorkspaceFlowState(input);

  // The reason is computed first and the column read off it, so there is no
  // path that reaches a column without going through a reason.
  const statusReason = attentionReason(input, {
    lifecycle: input.lifecycle,
    archiveIncomplete: input.archiveIncomplete,
    initQueuePosition: input.initQueuePosition,
    hasHadSessions: input.hasHadSessions,
    isWorking,
    isSessionStarting: input.isSessionStarting,
    pendingRequestType: input.pendingRequestType,
    onlyBackgroundWork: input.onlyBackgroundWork,
    inferredAction: input.inferredAction,
    reply: input.reply,
    prs: input.prs,
    answersAwaitBackgroundWork: input.answersAwaitBackgroundWork,
    delegatedMerge: input.delegatedMerge,
    hasSessionRuntimeError: input.hasSessionRuntimeError,
    flowPhase: flowState.phase,
    ciObservation: flowState.ciObservation,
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
    flowPhase: flowState.phase,
    ciObservation: flowState.ciObservation,
    ratchetButtonAnimated: flowState.shouldAnimateRatchetButton,
    statusReason,
  };
}
