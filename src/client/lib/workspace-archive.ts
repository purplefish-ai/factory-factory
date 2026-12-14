import type {
  KanbanColumn,
  PRState,
  RatchetState,
  RunScriptStatus,
  WorkspaceSidebarCiState,
} from '@/shared/core';
import { hasWorkspaceBackgroundProcesses, type SessionSummary } from '@/shared/session-runtime';
import { hasArchiveIncompleteMarker } from '@/shared/workspace-archive-incomplete';
import type { WorkspaceRetryAvailability } from '@/shared/workspace-init-retry';
import type { WorkspaceStatusReasonCode } from '@/shared/workspace-status-reason';

interface ArchiveWorkspaceStateLike {
  prSummary?: { totalCount: number; hasNonterminal: boolean };
  prState?: PRState | null;
  ratchetState?: RatchetState | null;
  gitStats?: { hasUncommitted: boolean } | null;
  kanbanColumn?: KanbanColumn | null;
  runScriptStatus?: RunScriptStatus | null;
  sessionSummaries?: Pick<SessionSummary, 'backgroundTaskCount'>[];
  sidebarStatus?: {
    ciState?: WorkspaceSidebarCiState | null;
  } | null;
}

interface ArchiveErrorLike {
  data?: {
    applicationErrorKind?: string | null;
  } | null;
}

export function isArchiveGitIndexLockedError(error: unknown): boolean {
  if (!(typeof error === 'object' && error !== null && 'data' in error)) {
    return false;
  }
  return (error as ArchiveErrorLike).data?.applicationErrorKind === 'GIT_INDEX_LOCKED';
}

/**
 * Whether the workspace's last archive stopped after worktree removal began.
 * The server derives this status reason from the persisted checkpoint, so snapshots carry it even
 * when the cached row's `initErrorMessage` is stale.
 */
export function isWorkspaceArchiveIncomplete(
  workspace: { statusReason?: { code: WorkspaceStatusReasonCode } | null } | null | undefined
): boolean {
  return workspace?.statusReason?.code === 'ARCHIVE_INCOMPLETE';
}

/** Older init responses may carry only the archive failure's historical message. */
export function isInitArchiveIncomplete(
  checkpoint: boolean | undefined,
  availability: WorkspaceRetryAvailability | undefined,
  message: string | null
): boolean {
  if (checkpoint !== undefined) {
    return checkpoint;
  }
  if (availability) {
    return availability.status === 'BLOCKED' && availability.reason === 'ARCHIVE_INCOMPLETE';
  }
  return hasArchiveIncompleteMarker(message);
}

/**
 * Only completed PRs can skip confirmation. Idle work can still have edits,
 * and archiving stops any dev server or shell left running after a merge.
 */
export function isWorkspaceDoneOrMerged(
  workspace: ArchiveWorkspaceStateLike | null | undefined
): boolean {
  if (!workspace) {
    return false;
  }

  if (
    (workspace.kanbanColumn && workspace.kanbanColumn !== 'DONE') ||
    workspace.gitStats?.hasUncommitted ||
    workspace.prSummary?.hasNonterminal ||
    hasWorkspaceBackgroundProcesses({
      sessionSummaries: workspace.sessionSummaries ?? [],
      runScriptStatus: workspace.runScriptStatus,
    })
  ) {
    return false;
  }
  return (
    workspace.prState === 'MERGED' ||
    workspace.prState === 'CLOSED' ||
    workspace.ratchetState === 'MERGED' ||
    workspace.sidebarStatus?.ciState === 'MERGED' ||
    workspace.sidebarStatus?.ciState === 'CLOSED'
  );
}
