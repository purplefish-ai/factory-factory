import {
  findWorkspaceSessionRuntimeError,
  isSessionSummaryWorking,
  selectActionSession,
  selectPendingSession,
  type SessionSummary,
} from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

export type AttentionRow = Pick<
  WorkspaceSummary<string | Date>,
  'id' | 'createdAt' | 'kanbanColumn' | 'pendingRequestType' | 'waitingSince' | 'statusReason'
> &
  Partial<Pick<WorkspaceSummary, 'lastActivityAt' | 'sessionSummaries' | 'doneSince'>>;

export function questionStatus(session: SessionSummary | undefined | null) {
  if (session?.pendingRequestType !== 'user_question' || !session.pendingTarget) {
    return null;
  }
  if (session.pendingTarget.delivery === 'blocking') {
    return { label: 'Waiting for your answer', continuing: false };
  }
  const continuing = isSessionSummaryWorking(session);
  return { label: continuing ? 'Question open, still working' : 'Question open', continuing };
}

/** During setup and archive the row follows the lifecycle, even if a chat retains a request. */
export function visiblePendingRequestType(row: AttentionRow) {
  const code = row.statusReason?.code;
  return row.kanbanColumn !== 'WAITING' || code === 'SETUP_FAILED' || code === 'ARCHIVE_INCOMPLETE'
    ? null
    : row.pendingRequestType;
}

export function workspaceAction(row: AttentionRow) {
  const pendingRequestType = visiblePendingRequestType(row);
  const session = pendingRequestType ? selectPendingSession(row.sessionSummaries ?? []) : null;
  const preview = session?.pendingTarget?.preview;
  return {
    pendingRequestType,
    question: questionStatus(session),
    text: preview || (row.statusReason?.needsUser ? row.statusReason.label : null),
  };
}

function time(value: string | Date | null | undefined, fallback: number) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : fallback;
}

export function compareCreated(a: AttentionRow, b: AttentionRow) {
  return time(b.createdAt, 0) - time(a.createdAt, 0) || a.id.localeCompare(b.id);
}

export function compareActivity(a: AttentionRow, b: AttentionRow) {
  const activity = (row: AttentionRow) => time(row.lastActivityAt, time(row.createdAt, 0));
  return activity(b) - activity(a) || compareCreated(a, b);
}

/**
 * Most recently moved into Done first. After a restart the entry is unknown, so
 * the latest message stands in: a workspace reaches Done after its last turn.
 */
export function compareDoneEntry(a: AttentionRow, b: AttentionRow) {
  const entered = (row: AttentionRow) =>
    time(row.doneSince, time(row.lastActivityAt, time(row.createdAt, 0)));
  return entered(b) - entered(a) || compareCreated(a, b);
}

export function isTurnHandoff(code: AttentionRow['statusReason']['code']) {
  return code === 'TURN_ACTION' || code === 'ANSWER_AVAILABLE';
}

export function matchesTurnHandoff(
  code: AttentionRow['statusReason']['code'],
  action: SessionSummary['inferredAction']
) {
  if (!action) {
    return false;
  }
  return action.kind === 'reply' ? code === 'ANSWER_AVAILABLE' : code === 'TURN_ACTION';
}

function attentionTime(row: AttentionRow) {
  const pending = visiblePendingRequestType(row);
  const request = pending ? selectPendingSession(row.sessionSummaries ?? [])?.pendingTarget : null;
  const actionTime = isTurnHandoff(row.statusReason?.code)
    ? selectActionSession(row.sessionSummaries ?? [])?.inferredAction?.timestamp
    : undefined;
  // On a cold start an older status may have no observed transition. Creation
  // time is stable, even as new progress messages and Git updates arrive.
  return time(request?.timestamp ?? actionTime ?? row.waitingSince, time(row.createdAt, 0));
}

export function compareAttention(a: AttentionRow, b: AttentionRow) {
  return attentionTime(a) - attentionTime(b) || a.id.localeCompare(b.id);
}

/** Dismiss only the visible chat. Never consume a pending interactive request. */
export function attentionDismissal(row: AttentionRow, chat?: string | null) {
  if (row.kanbanColumn !== 'WAITING' || row.pendingRequestType) {
    return null;
  }
  const sessions = row.sessionSummaries ?? [];
  const key = row.statusReason?.dismissKey ?? null;
  const errorChat =
    row.statusReason?.code === 'SESSION_ERROR'
      ? findWorkspaceSessionRuntimeError(sessions)?.sessionId
      : undefined;
  if (errorChat && chat != null && chat !== errorChat) {
    return null;
  }
  const selected = errorChat ?? chat;
  const owner =
    selected == null
      ? (selectActionSession(sessions) ?? sessions[0])
      : sessions.find((s) => s.sessionId === selected);
  if (!owner) {
    return null;
  }
  const turnId = owner.inferredAction?.turnId ?? null;
  const code = row.statusReason.code;
  if (isTurnHandoff(code)) {
    if (!turnId || !matchesTurnHandoff(code, owner.inferredAction)) {
      return null;
    }
  } else if (!key) {
    return null;
  }
  return { sessionId: owner.sessionId, turnId, key };
}
