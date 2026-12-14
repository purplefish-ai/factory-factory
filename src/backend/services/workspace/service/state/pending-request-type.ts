import type { PendingRequestType } from '@/shared/pending-request-types';
import { selectPendingSession, type SessionSummary } from '@/shared/session-runtime';

export function computePendingRequestType(
  summaries: readonly SessionSummary[]
): PendingRequestType | null {
  return selectPendingSession(summaries)?.pendingRequestType ?? null;
}
