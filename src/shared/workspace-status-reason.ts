import type { CIStatus, PRState, RatchetState, WorkspaceStatus } from '@/shared/core';
import type { WorkspaceCiObservation, WorkspaceFlowPhase } from '@/shared/workspace-flow-state';
import {
  kanbanColumnForStatusReason,
  type WorkspaceStatusReasonCode,
} from './kanban-column-projection';
import { PENDING_REQUEST_TYPES, type PendingRequestType } from './pending-request-constants';
import { PR_DELIVERY_BLOCKED_PAUSE_REASON, type PRMonitoringProjection } from './pr-monitoring';
import { PENDING_REPLY_LABEL } from './workspace-conversation-summary';
import { formatQueuePositionShort } from './workspace-init-queue-copy';
import type { WorkspacePullRequest } from './workspace-pr';

export const WAITING_FOR_REVIEW_STATUS = { label: 'Waiting for review', tone: 'waiting' } as const;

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

export {
  WORKSPACE_STATUS_REASON_CODES,
  type WorkspaceStatusReasonCode,
} from './kanban-column-projection';

export interface WorkspaceStatusReason {
  code: WorkspaceStatusReasonCode;
  label: string;
  tone: WorkspaceStatusReasonTone;
  needsUser: boolean;
  dismissKey?: string;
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
  /** Every active chat has finished its prompt and is running only background jobs. */
  onlyBackgroundWork?: boolean;
  inferredAction?: string | null;
  reply?: string;
  prs?: readonly Pick<WorkspacePullRequest, 'state' | 'reviewState'>[];
  /** A chat with a plain reply is still monitoring its work. */
  answersAwaitBackgroundWork?: boolean;
  delegatedMerge?: boolean;
  flowPhase: WorkspaceFlowPhase;
  ciObservation: WorkspaceCiObservation;
  prState: PRState;
  prCiStatus: CIStatus;
  ratchetState: RatchetState;
  ratchetEnabled: boolean;
  hasMergeConflict: boolean;
  dispatchStalled: boolean;
  prMonitoring?: PRMonitoringProjection;
  /** A live server or shell matters for archive warnings, never for placement. */
  hasBackgroundProcesses: boolean;
  /**
   * The worktree's cached Git stats against the base branch's merge base.
   * Null or absent when not computed yet: unknown changes never move a card.
   */
  gitStats?: WorkspaceStatusGitStats | null;
  /**
   * The workspace has had a PR, even one whose completion a follow-up
   * dismissed. Its branch may differ from the merge base only because the
   * base branch squash-merged it, so committed changes alone prove nothing.
   */
  hasPrHistory?: boolean;
}

/** The slice of `WorkspaceGitStats` placement reads; computed off the read path. */
export interface WorkspaceStatusGitStats {
  /** Tracked files that differ from the merge base, committed or not. */
  total: number;
  /** Any `git status` entry, including untracked files. */
  hasUncommitted: boolean;
}

type OptionalWorkspaceStatusReason = WorkspaceStatusReason | null;

function reason(
  code: WorkspaceStatusReasonCode,
  label: string,
  tone: WorkspaceStatusReasonTone
): WorkspaceStatusReason {
  return { code, label, tone, needsUser: kanbanColumnForStatusReason(code) === 'WAITING' };
}

export function deriveWorkspaceStatusReason(
  input: WorkspaceStatusReasonInput
): WorkspaceStatusReason {
  return (
    deriveArchiveReason(input) ??
    deriveLifecycleReason(input) ??
    derivePendingRequestReason(input) ??
    deriveActiveReason(input) ??
    deriveSessionErrorReason(input) ??
    deriveRemainingReason(input)
  );
}

/**
 * PR states an agent that is still watching its PR can act on itself: fix
 * checks, answer review, resolve conflicts, queue the merge. Monitoring setup
 * and delivery failures are app configuration the agent cannot repair.
 */
const AGENT_HANDLED_PR_CODES: ReadonlySet<WorkspaceStatusReasonCode> = new Set([
  'PR_NEEDS_ATTENTION',
  'MERGE_CONFLICT',
  'READY_TO_MERGE',
  'READY_FOR_REVIEW',
]);

function deriveRemainingReason(input: WorkspaceStatusReasonInput): WorkspaceStatusReason {
  const actionText = input.inferredAction?.trim();
  const action = actionText ? reason('TURN_ACTION', actionText, 'attention') : null;
  // The turn ended with a plain answer and no request, and the agent's own
  // monitors, subagents or goals are still running. The agent has said what
  // it does next, so its answer waits until that work ends. Shells such as
  // dev servers never count as agent work here.
  const agentContinues =
    !action &&
    input.isWorking &&
    input.onlyBackgroundWork === true &&
    input.answersAwaitBackgroundWork === true;
  const terminal = deriveTerminalPrReason(input);
  // A concrete decision or recovery step wins over passive checks and background jobs.
  const pr =
    terminal ??
    deriveMonitoringReason(input) ??
    deriveRatchetTroubleReason(input) ??
    derivePrFlowReason(input);
  const deferredToAgent = agentContinues && pr !== null && AGENT_HANDLED_PR_CODES.has(pr.code);
  // A requested merge stays with automation through CI. A question or
  // manual recovery still takes precedence, even after the merge.
  if (
    pr &&
    !deferredToAgent &&
    (pr.needsUser || (input.delegatedMerge && terminal?.code !== 'PR_CLOSED'))
  ) {
    return pr;
  }
  if (agentContinues) {
    return reason(
      'AGENT_WORKING',
      input.reply && input.reply !== PENDING_REPLY_LABEL
        ? input.reply
        : 'Background work in progress',
      'working'
    );
  }
  return (
    action ??
    (input.isWorking ? reason('AGENT_WORKING', 'Background work in progress', 'working') : null) ??
    pr ??
    deriveUnmergedChangesReason(input) ??
    (input.reply
      ? reason(
          'ANSWER_AVAILABLE',
          input.reply === PENDING_REPLY_LABEL ? 'Answer available' : input.reply,
          'attention'
        )
      : reason('IDLE', 'No action needed', 'neutral'))
  );
}

/**
 * Work at rest that never reached a pull request. Uncommitted edits, or
 * commits the base branch lacks, with no PR to carry them still need the user
 * to review, ship or discard them, so the workspace is not Done. A merged or
 * closed PR already settled its branch and is handled ahead of this, as is any
 * open PR, whose own state says what it needs. After a dismissed merge or close
 * only uncommitted edits count: a squash merge leaves the branch's commits
 * absent from the base branch, so the diff alone cannot tell shipped from new.
 */
function deriveUnmergedChangesReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  const stats = input.gitStats;
  if (!stats || input.flowPhase !== 'NO_PR') {
    return null;
  }
  if (stats.hasUncommitted) {
    return reason('UNMERGED_CHANGES', 'Review uncommitted changes', 'attention');
  }
  if (stats.total > 0 && !input.hasPrHistory) {
    return reason('UNMERGED_CHANGES', 'Review changes without a PR', 'attention');
  }
  return null;
}

/** An outstanding request can coexist with work, even after a merge. */
function derivePendingRequestReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  switch (input.pendingRequestType) {
    case 'permission_request':
      return reason('NEEDS_PERMISSION', 'Needs permission', 'attention');
    case 'plan_approval':
      return reason('NEEDS_PLAN_APPROVAL', 'Needs plan approval', 'attention');
    case 'user_question':
      return reason('NEEDS_ANSWER', 'Needs your answer', 'attention');
  }

  return null;
}

function deriveSessionErrorReason(
  input: WorkspaceStatusReasonInput
): OptionalWorkspaceStatusReason {
  if (input.hasSessionRuntimeError) {
    return reason('SESSION_ERROR', 'Retry after session error', 'danger');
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
    return reason('ARCHIVE_INCOMPLETE', 'Finish archiving workspace', 'danger');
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
    return reason('SETUP_FAILED', 'Review setup failure', 'danger');
  }

  return null;
}

function deriveActiveReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.isWorking && !input.onlyBackgroundWork) {
    return reason('AGENT_WORKING', 'Agent working', 'working');
  }

  if (input.isSessionStarting) {
    return reason('STARTING_SESSION', 'Starting session', 'working');
  }

  return null;
}

function deriveMonitoringReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  const config = input.prMonitoring;
  if (!config?.enabled || input.flowPhase === 'NO_PR') {
    return null;
  }
  if ((config.deliveryMode ?? 'MAIN') === 'MAIN' && !config.recipientSessionId) {
    return reason('PR_RECIPIENT_REQUIRED', 'Choose main conversation', 'attention');
  }
  if (config.pauseReason === 'USER_STOPPED' && config.pendingEventCount === 0) {
    return null;
  }
  if (config.pauseReason) {
    return [
      'DELIVERY_FAILED',
      'RESUME_FAILED',
      'INVALID_EVENT',
      'LEGACY_FIXER',
      PR_DELIVERY_BLOCKED_PAUSE_REASON,
    ].includes(config.pauseReason)
      ? reason('PR_DELIVERY_ERROR', 'Review failed PR delivery', 'danger')
      : reason('PR_UPDATES_PAUSED', 'Resume PR updates', 'waiting');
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

  // HTTP and live reads also set dispatchStalled for every pause. The explicit
  // pause above already determines whether there is anything to resume.
  if (input.ratchetEnabled && input.dispatchStalled && !input.prMonitoring?.pauseReason) {
    return reason('PR_DELIVERY_ERROR', 'Review failed PR delivery', 'danger');
  }

  if (input.hasMergeConflict) {
    return reason('MERGE_CONFLICT', 'Resolve merge conflict', 'attention');
  }

  return null;
}

function deriveTerminalPrReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (
    input.flowPhase === 'MERGED' ||
    input.prState === 'MERGED' ||
    input.ratchetState === 'MERGED'
  ) {
    return reason('MERGED', 'Merged', 'merged');
  }
  if (input.prState === 'CLOSED') {
    return reason('PR_CLOSED', 'PR closed', 'danger');
  }
  return null;
}

function derivePrFlowReason(input: WorkspaceStatusReasonInput): OptionalWorkspaceStatusReason {
  if (input.flowPhase === 'CI_WAIT') {
    return reason('WAITING_FOR_CI', 'Waiting for CI', 'waiting');
  }

  if (
    input.flowPhase === 'RATCHET_FIXING' ||
    (input.flowPhase !== 'NO_PR' && input.ciObservation === 'CHECKS_FAILED')
  ) {
    if (input.ratchetState === 'REVIEW_PENDING') {
      return reason('PR_NEEDS_ATTENTION', 'Address review feedback', 'waiting');
    }
    return reason('PR_NEEDS_ATTENTION', 'Review failing checks', 'waiting');
  }

  if (input.flowPhase === 'RATCHET_VERIFY') {
    return reason('CHECKING_PR', 'Checking PR', 'waiting');
  }

  if (input.flowPhase === 'READY') {
    const active = input.prs?.filter((pr) => pr.state !== 'MERGED' && pr.state !== 'CLOSED');
    if (
      input.prState === 'CHANGES_REQUESTED' ||
      active?.some(
        (pr) => pr.reviewState === 'CHANGES_REQUESTED' || pr.state === 'CHANGES_REQUESTED'
      )
    ) {
      return reason('PR_NEEDS_ATTENTION', 'Address review feedback', 'attention');
    }
    if (input.prState === 'DRAFT' || active?.some((pr) => pr.state === 'DRAFT')) {
      return reason('READY_FOR_REVIEW', 'Review draft PR', 'neutral');
    }
    if (active?.length && active.every((pr) => pr.reviewState === 'REVIEW_REQUIRED')) {
      return reason(
        'WAITING_FOR_REVIEW',
        WAITING_FOR_REVIEW_STATUS.label,
        WAITING_FOR_REVIEW_STATUS.tone
      );
    }
  }

  if (input.flowPhase === 'READY' && input.ciObservation === 'CHECKS_PASSED') {
    return reason('READY_TO_MERGE', 'Ready to merge', 'success');
  }

  if (input.flowPhase === 'READY') {
    return reason('READY_FOR_REVIEW', 'Ready for review', 'neutral');
  }

  return null;
}
