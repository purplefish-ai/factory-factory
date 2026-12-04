/** Pure rules behind `useWorkspaceInitStatus`. */
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';

interface InitStatusQueryState {
  status: string;
  data?: { status?: string; retryAvailability?: WorkspaceRetryAvailability };
}

/** Polls until setup settles and its retry availability is final. */
export function getInitStatusRefetchInterval(query: InitStatusQueryState): number | false {
  const status = query.data?.status;
  const availability = query.data?.retryAvailability;
  if (query.status === 'error' || !availability) {
    return POLL_INTERVAL_MS.progress;
  }
  if (
    availability.status === 'BLOCKED' &&
    !['NOT_RETRYABLE', 'RETRY_LIMIT', 'ARCHIVE_INCOMPLETE'].includes(availability.reason)
  ) {
    return POLL_INTERVAL_MS.progress;
  }
  return status === 'READY' ||
    status === 'FAILED' ||
    status === 'ARCHIVING' ||
    status === 'ARCHIVED'
    ? false
    : POLL_INTERVAL_MS.progress;
}

/** Cached status whose refresh failed cannot vouch that a retry is still allowed. */
export function withCheckedRetryAvailability<T extends { retryAvailability: unknown }>(
  initStatus: T | undefined,
  refreshFailed: boolean
) {
  return initStatus && refreshFailed
    ? {
        ...initStatus,
        retryAvailability: {
          status: 'BLOCKED' as const,
          reason: 'AUTHORITY_UNAVAILABLE' as const,
          explanation: 'Setup retry availability could not be checked. Refresh and try again.',
        },
      }
    : initStatus;
}

export interface ObservedInitStatus {
  workspaceId: string;
  status: string;
  hasWorktreePath: boolean;
}

/**
 * Whether the worktree or READY appeared while the page was open, so the
 * workspace detail should refresh (worktreePath, agentSessions) and the chat can
 * connect. The detail read when the page opened already reflects the first
 * status, so that status refreshes only a detail still missing its worktree.
 */
export function didWorkspaceBecomeAvailable(
  previous: ObservedInitStatus | undefined,
  current: ObservedInitStatus,
  detailHasWorktreePath: boolean
): boolean {
  const sameWorkspace = previous?.workspaceId === current.workspaceId ? previous : undefined;
  return sameWorkspace
    ? (current.hasWorktreePath && !sameWorkspace.hasWorktreePath) ||
        (current.status === 'READY' && sameWorkspace.status !== 'READY')
    : (current.hasWorktreePath || current.status === 'READY') && !detailHasWorktreePath;
}

/**
 * The setup script failed after the worktree was created: a non-blocking
 * banner with retry. Covers the legacy FAILED-with-worktree status and the
 * READY-with-warning status.
 */
export function isSetupScriptFailed(
  status: string | undefined,
  hasWorktreePath: boolean,
  initErrorMessage: string | null
): boolean {
  return (status === 'FAILED' && hasWorktreePath) || (status === 'READY' && !!initErrorMessage);
}

/**
 * Whether the user dismissed this setup warning. Null until the init status
 * loads, so a warning never shows before its dismissal is known. A dismissal in
 * this visit counts at once; otherwise only a dismissible warning with an error
 * message reads the remembered one.
 */
export function getSetupWarningDismissed({
  hasStatus,
  initErrorMessage,
  dismissible,
  dismissedThisVisit,
  isRemembered,
}: {
  hasStatus: boolean;
  initErrorMessage: string | null;
  dismissible: boolean;
  dismissedThisVisit: boolean;
  isRemembered: () => boolean;
}): boolean | null {
  if (!hasStatus) {
    return null;
  }
  return dismissedThisVisit || (Boolean(initErrorMessage) && dismissible && isRemembered());
}
