import { KanbanColumn } from '@/shared/core';

export const WORKSPACE_STATUS_REASON_CODES = [
  'NEEDS_PERMISSION',
  'NEEDS_PLAN_APPROVAL',
  'NEEDS_ANSWER',
  'TURN_ACTION',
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
  'WAITING_FOR_REVIEW',
  'ANSWER_AVAILABLE',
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
  'READY_TO_MERGE',
  'READY_FOR_REVIEW',
  'UNMERGED_CHANGES',
  'IDLE',
] as const;

export type WorkspaceStatusReasonCode = (typeof WORKSPACE_STATUS_REASON_CODES)[number];

/**
 * The Kanban column is a projection of the status reason, not a second opinion.
 *
 * The column and the card label used to be derived independently from
 * overlapping inputs, which let them disagree: a dev server moved a card out of
 * "Ready to merge", and a conflicted PR read as "Checking PR". Typing this as a
 * total `Record` over the code union makes an unmapped code a compile error, so
 * the two cannot drift apart again.
 *
 * WAITING always requires a user action. WORKING includes outside review,
 * CI and queued delivery and does not imply a running agent.
 */
export const KANBAN_COLUMN_BY_STATUS_REASON_CODE: Record<
  WorkspaceStatusReasonCode,
  KanbanColumn | null
> = {
  // Automation or an outside reviewer owns the next action.
  WAITING_FOR_SETUP: KanbanColumn.WORKING,
  SETTING_UP: KanbanColumn.WORKING,
  STARTING_SESSION: KanbanColumn.WORKING,
  AGENT_WORKING: KanbanColumn.WORKING,
  WAITING_FOR_REVIEW: KanbanColumn.WORKING,
  WAITING_FOR_CI: KanbanColumn.WORKING,
  FIXING_CI_FAILURES: KanbanColumn.WORKING,
  FIXING_REVIEW_COMMENTS: KanbanColumn.WORKING,
  FIXING_MERGE_CONFLICT: KanbanColumn.WORKING,
  CHECKING_PR: KanbanColumn.WORKING,
  PR_UPDATE_QUEUED: KanbanColumn.WORKING,

  // A user owns the next action.
  PR_RECIPIENT_REQUIRED: KanbanColumn.WAITING,
  PR_UPDATES_PAUSED: KanbanColumn.WAITING,
  PR_DELIVERY_ERROR: KanbanColumn.WAITING,
  PR_NEEDS_ATTENTION: KanbanColumn.WAITING,
  NEEDS_PERMISSION: KanbanColumn.WAITING,
  NEEDS_PLAN_APPROVAL: KanbanColumn.WAITING,
  NEEDS_ANSWER: KanbanColumn.WAITING,
  TURN_ACTION: KanbanColumn.WAITING,
  ANSWER_AVAILABLE: KanbanColumn.WAITING,
  SESSION_ERROR: KanbanColumn.WAITING,
  SETUP_FAILED: KanbanColumn.WAITING,
  ARCHIVE_INCOMPLETE: KanbanColumn.WAITING,
  MERGE_CONFLICT: KanbanColumn.WAITING,
  RATCHET_STALLED: KanbanColumn.WAITING,
  READY_TO_MERGE: KanbanColumn.WAITING,
  READY_FOR_REVIEW: KanbanColumn.WAITING,
  UNMERGED_CHANGES: KanbanColumn.WAITING,

  // No outstanding action. Archive safety is checked separately.
  IDLE: KanbanColumn.DONE,
  MERGED: KanbanColumn.DONE,
  PR_CLOSED: KanbanColumn.DONE,

  // Excluded from the board rather than placed in a column.
  ARCHIVING: null,
  ARCHIVED: null,
};

export function kanbanColumnForStatusReason(code: WorkspaceStatusReasonCode): KanbanColumn | null {
  return KANBAN_COLUMN_BY_STATUS_REASON_CODE[code];
}
