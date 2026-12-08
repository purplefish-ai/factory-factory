import type { CIStatus, PRState, RatchetState, WorkspaceStatus } from '@/shared/core';
import type { WorkspaceCiObservation, WorkspaceFlowPhase } from '@/shared/workspace-flow-state';
import { PENDING_REQUEST_TYPES, type PendingRequestType } from './pending-request-constants';
import { PR_DELIVERY_BLOCKED_PAUSE_REASON, type PRMonitoringProjection } from './pr-monitoring';
import { formatQueuePositionShort } from './workspace-init-queue-copy';

export const WORKSPACE_PENDING_REQUEST_TYPES = PENDING_REQUEST_TYPES;

export type WorkspacePendingRequestType = PendingRequestType;

export const WORKSPACE_STATUS_REASON_TONES = [
  'neutral',
  'working',
  'waiting',
  'attention',
  'success',
  'danger',
  'merged',
] as const;

export type WorkspaceStatusReasonTone = (typeof WORKSPACE_STATUS_REASON_TONES)[number];

export const WORKSPACE_STATUS_REASON_CODES = [
  'NEEDS_PERMISSION',
  'NEEDS_PLAN_APPROVAL',
  'NEEDS_ANSWER',
  'SESSION_ERROR',
  'WAITING_FOR_SETUP',
  'SETTING_UP',
  'SETUP_FAILED',
  'ARCHIVE_INCOMPLETE',
  'ARCHIVING',
  'ARCHIVED',
  'AGENT_WORKING',
  'STARTING_SESSION',
  'WAITING_FOR_CI',
  'FIXING_CI_FAILURES',
  'FIXING_REVIEW_COMMENTS',
  'FIXING_MERGE_CONFLICT',
  'MERGE_CONFLICT',
  'RATCHET_STALLED',
  'PR_RECIPIENT_REQUIRED',
  'PR_UPDATES_PAUSED',
  'PR_UPDATE_QUEUED',
  'PR_DELIVERY_ERROR',
  'PR_NEEDS_ATTENTION',
  'CHECKING_PR',
  'MERGED',
  'PR_CLOSED',
  'BACKGROUND_PROCESSES_RUNNING',
  'READY_TO_MERGE',
  'READY_FOR_REVIEW',
  'NO_SESSION_STARTED',
  'READY_FOR_NEXT_PROMPT',
] as const;

export type WorkspaceStatusReasonCode = (typeof WORKSPACE_STATUS_REASON_CODES)[number];

export interface WorkspaceStatusReason {
  code: WorkspaceStatusReasonCode;
  label: string;
  tone: WorkspaceStatusReasonTone;
  needsUser: boolean;
}

export interface WorkspaceStatusReasonInput {
  lifecycle: WorkspaceStatus;
  /**
   * The archive reached its durable pre-removal checkpoint and did not finish.
   */
  archiveIncomplete?: boolean;
  /** Initializations ahead in the provisioning queue; null or absent when not waiting. */
  initQueuePosition?: number | null;
  hasHadSessions: boolean;
  isWorking: boolean;
  isSessionStarting: boolean;
  pendingRequestType: WorkspacePendingRequestType | null;
  hasSessionRuntimeError?: boolean;
  flowPhase: WorkspaceFlowPhase;
  ciObservation: WorkspaceCiObservation;
  prState: PRState;
  prCiStatus: CIStatus;
  ratchetState: RatchetState;
  ratchetEnabled: boolean;
  hasMergeConflict: boolean;
  dispatchStalled: boolean;
  prMonitoring?: PRMonitoringProjection;
  /**
   * Agent background tasks (shells included) or the workspace dev server are
   * still running. Only a merged or closed PR reads this: it keeps the card out
   * of Done while something the workspace started is still alive.
   */
  hasBackgroundProcesses: boolean;
}

type OptionalWorkspaceStatusReason = WorkspaceStatusReason | null;

function reason(
  code: WorkspaceStatusReasonCode,
  label: string,
  tone: WorkspaceStatusReasonTone,
  needsUser = false
): WorkspaceStatusReason {
  return { code, label, tone, needsUser };
}

export function deriveWorkspaceStatusReason(
  input: WorkspaceStatusReasonInput
): WorkspaceStatusReason {
  return (
    deriveArchiveReason(input) ??
    derivePendingRequestReason(input) ??
    deriveTerminalPrReason(input) ??
    deriveSessionErrorReason(input) ??
    deriveLifecycleReason(input) ??
    deriveActiveReason(input) ??
    deriveMonitoringReason(input) ??
    deriveRatchetTroubleReason(input) ??
    derivePrFlowReason(input) ??
    deriveIdleReason(input)
  );
}

/**
 * A request the agent is blocked on. It outranks a merged or closed PR: the
 * agent is still waiting on the user, so the card must not sit in Done.
 */
function derivePendingRequestReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  switch (input.pendingRequestType) {
    case 'permission_request':
      return reason('NEEDS_PERMISSION', 'Needs permission', 'attention', true);
    case 'plan_approval':
      return reason('NEEDS_PLAN_APPROVAL', 'Needs plan approval', 'attention', true);
    case 'user_question':
      return reason('NEEDS_ANSWER', 'Needs your answer', 'attention', true);
  }

  return null;
}

function deriveSessionErrorReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  if (input.hasSessionRuntimeError) {
    return reason('SESSION_ERROR', 'Session error', 'danger', true);
  }

  return null;
}

/**
 * The archive states: the two lifecycle states that take a workspace off the
 * board entirely, and a FAILED archive that left it on the board.
 *
 * Split out of `deriveLifecycleReason` so it can run first in the chain: a
 * workspace being archived (or already archived) must not be reported as a
 * merged/closed PR, a pending request, or any other reason below it. An
 * incomplete archive is not a setup failure either: setup retry is blocked for
 * it and archiving again is the only way forward, so it wins over a merged PR
 * that would otherwise move the card to Done as though nothing were left to do.
 */
function deriveArchiveReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.lifecycle === 'FAILED' && input.archiveIncomplete) {
    return reason('ARCHIVE_INCOMPLETE', 'Archive incomplete', 'danger', true);
  }
  if (input.lifecycle === 'ARCHIVING') {
    return reason('ARCHIVING', 'Archiving', 'working');
  }
  if (input.lifecycle === 'ARCHIVED') {
    return reason('ARCHIVED', 'Archived', 'neutral');
  }

  return null;
}

function deriveLifecycleReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  // A position exists only while queued; a retry may already be PROVISIONING or
  // READY, where a working agent still reports its own activity.
  if (
    typeof input.initQueuePosition === 'number' &&
    (input.lifecycle === 'NEW' ||
      input.lifecycle === 'PROVISIONING' ||
      input.lifecycle === 'READY') &&
    !input.isWorking &&
    !input.isSessionStarting
  ) {
    return reason(
      'WAITING_FOR_SETUP',
      `Waiting to set up (${formatQueuePositionShort(input.initQueuePosition)})`,
      'neutral'
    );
  }
  if (input.lifecycle === 'NEW' || input.lifecycle === 'PROVISIONING') {
    return reason('SETTING_UP', 'Setting up workspace', 'working');
  }
  if (input.lifecycle === 'FAILED') {
    return reason('SETUP_FAILED', 'Setup failed', 'danger', true);
  }

  return null;
}

function deriveActiveReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.isWorking) {
    return reason('AGENT_WORKING', 'Agent working', 'working');
  }

  if (input.isSessionStarting) {
    return reason('STARTING_SESSION', 'Starting session', 'working');
  }

  return null;
}

/**
 * The two PR states the automation cannot make progress on by itself.
 *
 * Split out of `derivePrFlowReason` only to keep that function under the
 * cognitive-complexity limit; it runs immediately before it, so the precedence
 * is the same as if these were its first two branches.
 */
function deriveMonitoringReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  const config = input.prMonitoring;
  if (!config?.enabled) {
    return null;
  }
  if ((config.deliveryMode ?? 'MAIN') === 'MAIN' && !config.recipientSessionId) {
    return reason('PR_RECIPIENT_REQUIRED', 'Choose main conversation', 'attention', true);
  }
  if (config.pauseReason) {
    return [
      'DELIVERY_FAILED',
      'RESUME_FAILED',
      'INVALID_EVENT',
      'LEGACY_FIXER',
      PR_DELIVERY_BLOCKED_PAUSE_REASON,
    ].includes(config.pauseReason)
      ? reason('PR_DELIVERY_ERROR', 'PR update delivery needs attention', 'danger', true)
      : reason('PR_UPDATES_PAUSED', 'PR updates paused', 'waiting', true);
  }
  if (config.pendingEventCount) {
    return reason('PR_UPDATE_QUEUED', 'PR update queued for next turn', 'waiting');
  }
  return null;
}

function deriveRatchetTroubleReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  // Both branches are statements about a pull request, so neither may speak for
  // a workspace that has none. `hasMergeConflict` and `dispatchStalled` are
  // cached facts about the PR a workspace used to have; without this gate, a
  // workspace whose PR went away while one of them was set would report
  // "Merge conflict" or "Auto-fix stalled" instead of the idle reason it has
  // earned. Terminal PRs are already handled ahead of this, so `NO_PR` is the
  // only phase to exclude.
  if (input.flowPhase === 'NO_PR') {
    return null;
  }

  if (input.ratchetEnabled && input.dispatchStalled) {
    return reason('PR_DELIVERY_ERROR', 'PR update delivery needs attention', 'attention', true);
  }

  if (input.hasMergeConflict) {
    return reason('MERGE_CONFLICT', 'Merge conflict', 'attention', true);
  }

  return null;
}

/**
 * Terminal PRs describe an idle workspace, but a new chat can still do work.
 *
 * Split out of `derivePrFlowReason`, and run ahead of the rest of the chain
 * except archive state and pending requests, so an idle merged or closed PR is
 * reported as such even when a session error or FAILED lifecycle would
 * otherwise win. Starting or active sessions use the normal
 * lifecycle/activity rules. Background processes keep a terminal PR in
 * Waiting, because the user still owns stopping them.
 */
function deriveTerminalPrReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.isWorking || input.isSessionStarting) {
    return null;
  }

  if (
    input.flowPhase === 'MERGED' ||
    input.prState === 'MERGED' ||
    input.ratchetState === 'MERGED'
  ) {
    return input.hasBackgroundProcesses
      ? reason(
          'BACKGROUND_PROCESSES_RUNNING',
          'Merged · background processes running',
          'waiting',
          true
        )
      : reason('MERGED', 'Merged', 'merged');
  }

  if (input.prState === 'CLOSED') {
    if (input.hasBackgroundProcesses) {
      return reason(
        'BACKGROUND_PROCESSES_RUNNING',
        'PR closed · background processes running',
        'waiting',
        true
      );
    }
    // Closed (unmerged) PRs read as red, matching GitHub and the PR state chips.
    return reason('PR_CLOSED', 'PR closed', 'danger');
  }

  return null;
}

function derivePrFlowReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.flowPhase === 'CI_WAIT') {
    return reason('WAITING_FOR_CI', 'Waiting for CI', 'waiting');
  }

  if (input.flowPhase === 'RATCHET_FIXING') {
    if (input.ratchetState === 'REVIEW_PENDING') {
      return reason('PR_NEEDS_ATTENTION', 'Review feedback awaiting action', 'waiting', true);
    }
    return reason('PR_NEEDS_ATTENTION', 'CI failure awaiting action', 'waiting', true);
  }

  if (input.flowPhase === 'RATCHET_VERIFY') {
    return reason('CHECKING_PR', 'Checking PR', 'waiting');
  }

  if (input.flowPhase === 'READY' && input.ciObservation === 'CHECKS_PASSED') {
    return reason('READY_TO_MERGE', 'Ready to merge', 'success', true);
  }

  if (input.flowPhase === 'READY') {
    return reason('READY_FOR_REVIEW', 'Ready for review', 'neutral', true);
  }

  return null;
}

function deriveIdleReason(input: WorkspaceStatusReasonInput): WorkspaceStatusReason {
  if (!input.hasHadSessions) {
    return reason('NO_SESSION_STARTED', 'No session started', 'neutral', true);
  }

  return reason('READY_FOR_NEXT_PROMPT', 'Ready for next prompt', 'neutral', true);
}
