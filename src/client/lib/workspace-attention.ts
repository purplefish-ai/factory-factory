import {
  isSessionSummaryWorking,
  selectActionSession,
  selectPendingSession,
  type SessionSummary,
} from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

type Row = Pick<
  WorkspaceSummary<string | Date>,
  'id' | 'createdAt' | 'kanbanColumn' | 'pendingRequestType' | 'waitingSince' | 'statusReason'
> &
  Partial<Pick<WorkspaceSummary, 'lastActivityAt' | 'sessionSummaries'>>;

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
export function visiblePendingRequestType(row: Row) {
  const code = row.statusReason?.code;
  return row.kanbanColumn !== 'WAITING' || code === 'SETUP_FAILED' || code === 'ARCHIVE_INCOMPLETE'
    ? null
    : row.pendingRequestType;
}

export function workspaceAction(row: Row) {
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

export function compareCreated(a: Row, b: Row) {
  return time(b.createdAt, 0) - time(a.createdAt, 0) || a.id.localeCompare(b.id);
}

export function compareActivity(a: Row, b: Row) {
  const activity = (row: Row) => time(row.lastActivityAt, time(row.createdAt, 0));
  return activity(b) - activity(a) || compareCreated(a, b);
}

function priority(row: Row) {
  const pending = visiblePendingRequestType(row);
  const request = pending ? selectPendingSession(row.sessionSummaries ?? [])?.pendingTarget : null;
  const rank = pending ? (request?.delivery === 'async' ? 1 : 0) : 2;
  const actionTime =
    row.statusReason?.code === 'TURN_ACTION'
      ? selectActionSession(row.sessionSummaries ?? [])?.inferredAction?.timestamp
      : undefined;
  return {
    rank,
    since: time(request?.timestamp ?? actionTime ?? row.waitingSince, Number.MAX_SAFE_INTEGER),
  };
}

export function compareAttention(a: Row, b: Row) {
  const left = priority(a);
  const right = priority(b);
  return left.rank - right.rank || left.since - right.since || a.id.localeCompare(b.id);
}
