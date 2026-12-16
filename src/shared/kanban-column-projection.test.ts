import { describe, expect, it } from 'vitest';
import {
  KANBAN_COLUMN_BY_STATUS_REASON_CODE,
  kanbanColumnForStatusReason,
} from './kanban-column-projection';
import { WORKSPACE_STATUS_REASON_CODES } from './workspace-status-reason';

describe('kanbanColumnForStatusReason', () => {
  it('maps every status reason code', () => {
    for (const code of WORKSPACE_STATUS_REASON_CODES) {
      expect(KANBAN_COLUMN_BY_STATUS_REASON_CODE).toHaveProperty(code);
    }
  });

  it('puts every state where automation or a reviewer owns the next action in WORKING', () => {
    for (const code of [
      'WAITING_FOR_SETUP',
      'CHECKING_PR',
      'PR_UPDATE_QUEUED',
      'SETTING_UP',
      'STARTING_SESSION',
      'AGENT_WORKING',
      'WAITING_FOR_CI',
      'WAITING_FOR_REVIEW',
      'FIXING_CI_FAILURES',
      'FIXING_REVIEW_COMMENTS',
      'FIXING_MERGE_CONFLICT',
    ] as const) {
      expect(kanbanColumnForStatusReason(code)).toBe('WORKING');
    }
  });

  it('puts every state where a human owns the next action in WAITING', () => {
    for (const code of [
      'NEEDS_PERMISSION',
      'NEEDS_PLAN_APPROVAL',
      'NEEDS_ANSWER',
      'SESSION_ERROR',
      'SETUP_FAILED',
      'MERGE_CONFLICT',
      'RATCHET_STALLED',
      'ARCHIVE_INCOMPLETE',
      'PR_NEEDS_ATTENTION',
      'PR_UPDATES_PAUSED',
      'PR_RECIPIENT_REQUIRED',
      'PR_DELIVERY_ERROR',
      'READY_TO_MERGE',
      'READY_FOR_REVIEW',
      'UNMERGED_CHANGES',
    ] as const) {
      expect(kanbanColumnForStatusReason(code)).toBe('WAITING');
    }
  });

  it('puts idle workspaces and terminal pull requests in DONE and archiving workspaces off the board', () => {
    expect(kanbanColumnForStatusReason('ANSWER_AVAILABLE')).toBe('DONE');
    expect(kanbanColumnForStatusReason('IDLE')).toBe('DONE');
    expect(kanbanColumnForStatusReason('MERGED')).toBe('DONE');
    expect(kanbanColumnForStatusReason('PR_CLOSED')).toBe('DONE');
    expect(kanbanColumnForStatusReason('ARCHIVING')).toBeNull();
    expect(kanbanColumnForStatusReason('ARCHIVED')).toBeNull();
  });
});
