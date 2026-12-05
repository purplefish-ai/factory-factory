import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { useProjectWorkspaceQuery } from '@/client/data/use-project-workspace-query';
import { useWorkspaceUnreadCounts } from '@/client/features/inbox';
import { type ProjectIssuesStatus, useProjectIssues } from '@/client/features/project-issues';
import { useRenameWorkspace, useToggleRatcheting } from '@/client/features/workspace';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import { runInBackground } from '@/client/lib/background-task';
import type { NormalizedIssue } from '@/client/lib/issue-normalization';
import type { IssueProvider } from '@/shared/core';
import type { WorkspaceWithKanban } from './kanban-card';
import { useBoardArchive } from './use-board-archive';

/**
 * Board UI state: the project, selection mode, the inline form, Quick Chat and
 * commands in flight. Server data has its own contexts, so a refetch of the
 * list or the issues does not re-render a consumer that reads only this.
 */
interface KanbanState {
  projectId: string;
  projectSlug: string;
  issueProvider: IssueProvider;
  isSyncing: boolean;
  /** Workspaces whose PR-updates toggle is in flight; each card shows its own. */
  togglingWorkspaceIds: readonly string[];
  archiveGitLockWorkspaceIds: string[];
  isBulkArchiving: boolean;
  isArchiving: boolean;
  /** Selection mode: cards show checkboxes and a click selects instead of opening. */
  isSelecting: boolean;
  showInlineForm: boolean;
  /** Increments on every explicit "New Workspace" request, even if the form is already open. */
  inlineFormRequest: number;
  quickChatWorkspaceId: string | null;
}

/** The board's workspace list, without workspaces that are archiving. */
interface KanbanWorkspaces {
  workspaces: WorkspaceWithKanban[] | undefined;
  unreadMailCounts?: Record<string, number>;
  isLoading: boolean;
  /** The workspace list's error; cached workspaces stay listed beside it. */
  error: { message: string } | null;
  isFetching: boolean;
}

/** The project's assigned issues that no workspace has taken. */
interface KanbanIssues {
  issues: NormalizedIssue[] | undefined;
  issuesStatus: ProjectIssuesStatus;
  issuesError: string | null;
  isFetchingIssues: boolean;
}

/** Board commands; each keeps its identity for the provider's lifetime. */
interface KanbanActions {
  refetchIssues: () => void;
  refetch: () => void;
  syncAndRefetch: () => void;
  /** Failures are reported by useToggleRatcheting's error toast. */
  toggleWorkspaceRatcheting: (workspaceId: string, enabled: boolean) => void;
  renameWorkspace: (workspaceId: string, name: string) => Promise<void>;
  archiveWorkspace: (workspaceId: string, removeGitIndexLock?: boolean) => Promise<void>;
  /**
   * Archives exactly these workspaces and reports each failure (index-lock
   * failures through the lock dialog). Resolves with the IDs that failed.
   */
  archiveWorkspaces: (ids: readonly string[]) => Promise<{ failedIds: string[] }>;
  startSelecting: () => void;
  stopSelecting: () => void;
  dismissArchiveGitLock: () => void;
  retryGitLockedArchives: (removeGitIndexLock: boolean) => Promise<void>;
  setShowInlineForm: (show: boolean) => void;
  /** Opens the new workspace form and asks the board to reveal it (e.g. switch the mobile tab). */
  requestInlineForm: () => void;
  openQuickChat: (workspaceId: string) => void;
  closeQuickChat: () => void;
}

const KanbanStateContext = createContext<KanbanState | null>(null);
const KanbanWorkspacesContext = createContext<KanbanWorkspaces | null>(null);
const KanbanIssuesContext = createContext<KanbanIssues | null>(null);
const KanbanActionsContext = createContext<KanbanActions | null>(null);

function useRequiredContext<T>(context: React.Context<T | null>, hook: string): T {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${hook} must be used within a KanbanProvider`);
  }
  return value;
}

/** Board UI state; the consumer re-renders when any of it changes, but not on a refetch. */
export function useKanbanState(): KanbanState {
  return useRequiredContext(KanbanStateContext, 'useKanbanState');
}

/** The board's workspace list; the consumer re-renders when the list changes. */
export function useKanbanWorkspaces(): KanbanWorkspaces {
  return useRequiredContext(KanbanWorkspacesContext, 'useKanbanWorkspaces');
}

/** The Todo column's issues; the consumer re-renders when the issues change. */
export function useKanbanIssues(): KanbanIssues {
  return useRequiredContext(KanbanIssuesContext, 'useKanbanIssues');
}

/** Board commands. They never change, so they never re-render a consumer. */
export function useKanbanActions(): KanbanActions {
  return useRequiredContext(KanbanActionsContext, 'useKanbanActions');
}

interface KanbanProviderProps {
  projectId: string;
  projectSlug: string;
  issueProvider: IssueProvider;
  children: ReactNode;
}

export function KanbanProvider({
  projectId,
  projectSlug,
  issueProvider,
  children,
}: KanbanProviderProps) {
  const unreadMailCounts = useWorkspaceUnreadCounts(projectId);
  const {
    data: projectWorkspaces,
    isLoading: isLoadingWorkspaces,
    error: errorWorkspaces,
    isFetching: isFetchingWorkspaces,
    refetch: refetchWorkspaces,
  } = useProjectWorkspaceQuery(projectId);

  // The board and the sidebar read one list. A null column means the board
  // excludes the workspace (it is archiving), so that filter is the board's
  // view of the shared data rather than a separate fetch.
  const workspaces = useMemo(
    () => projectWorkspaces?.workspaces.filter((workspace) => workspace.kanbanColumn !== null),
    [projectWorkspaces]
  );

  const syncMutation = trpc.workspace.syncAllPRStatuses.useMutation({
    onError: (error) => toast.error(`Couldn't sync PR statuses. ${error.message}`),
  });
  const toggleRatchetingMutation = useToggleRatcheting(projectId);
  const renameMutation = useRenameWorkspace(projectId);
  const archive = useBoardArchive(projectId, workspaces);
  const {
    issues,
    isFetching: isFetchingIssues,
    status: issuesStatus,
    error: issuesError,
    refetch: refetchProjectIssues,
  } = useProjectIssues(projectId, issueProvider, {
    // Deliberately the unfiltered list: `workspaces` drops null-column
    // workspaces for the board's benefit, and an archiving workspace still owns
    // its issue until the archive completes.
    workspaceIssueLinks: projectWorkspaces?.workspaces,
    optimisticWorkspaceIssueLinks: archive.archivingWorkspaceIssueLinks,
  });
  const [showInlineForm, setShowInlineForm] = useState(false);
  const [inlineFormRequest, setInlineFormRequest] = useState(0);
  const [quickChatWorkspaceId, setQuickChatWorkspaceId] = useState<string | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);

  // Commands read this render's values through useStableCallback, so each
  // keeps one identity and the memoized cards skip unrelated board updates.
  const refetchIssues = useStableCallback(() => {
    void refetchProjectIssues();
  });

  const refetch = useStableCallback(() => {
    runInBackground(refetchWorkspaces());
    runInBackground(refetchProjectIssues());
  });

  const syncAndRefetch = useStableCallback(() => {
    // An explicit Sync click bypasses the automatic refresh throttles.
    syncMutation.mutate({ projectId, force: true });
    refetch();
  });

  const toggleWorkspaceRatcheting = useStableCallback((workspaceId: string, enabled: boolean) => {
    // Pending state, settle-time invalidation and the error toast live in the
    // shared useToggleRatcheting hook.
    toggleRatchetingMutation.mutate({ workspaceId, enabled });
  });

  // Resolves once the renamed workspace has refetched (see useRenameWorkspace).
  const renameWorkspace = useStableCallback(async (workspaceId: string, name: string) => {
    await renameMutation.mutateAsync({ id: workspaceId, name });
  });

  const { archiveWorkspace, archiveWorkspaces, dismissArchiveGitLock, retryGitLockedArchives } =
    archive;
  const actions = useMemo<KanbanActions>(
    () => ({
      refetchIssues,
      refetch,
      syncAndRefetch,
      toggleWorkspaceRatcheting,
      renameWorkspace,
      archiveWorkspace,
      archiveWorkspaces,
      startSelecting: () => setIsSelecting(true),
      stopSelecting: () => setIsSelecting(false),
      dismissArchiveGitLock,
      retryGitLockedArchives,
      setShowInlineForm,
      requestInlineForm: () => {
        setShowInlineForm(true);
        setInlineFormRequest((count) => count + 1);
      },
      openQuickChat: setQuickChatWorkspaceId,
      closeQuickChat: () => setQuickChatWorkspaceId(null),
    }),
    [
      archiveWorkspace,
      archiveWorkspaces,
      dismissArchiveGitLock,
      retryGitLockedArchives,
      refetch,
      refetchIssues,
      renameWorkspace,
      syncAndRefetch,
      toggleWorkspaceRatcheting,
    ]
  );

  // Keyed on the IDs, so the state holds while the same toggles are in flight
  // even if the hook hands back a new array.
  const togglingKey = toggleRatchetingMutation.pendingWorkspaceIds.join(' ');
  const togglingWorkspaceIds = useMemo(
    () => (togglingKey ? togglingKey.split(' ') : []),
    [togglingKey]
  );

  const state = useMemo<KanbanState>(
    () => ({
      projectId,
      projectSlug,
      issueProvider,
      isSyncing: syncMutation.isPending,
      togglingWorkspaceIds,
      archiveGitLockWorkspaceIds: archive.archiveGitLockWorkspaceIds,
      isBulkArchiving: archive.isBulkArchiving,
      isArchiving: archive.isArchiving,
      isSelecting,
      showInlineForm,
      inlineFormRequest,
      quickChatWorkspaceId,
    }),
    [
      projectId,
      projectSlug,
      issueProvider,
      syncMutation.isPending,
      togglingWorkspaceIds,
      archive.archiveGitLockWorkspaceIds,
      archive.isBulkArchiving,
      archive.isArchiving,
      isSelecting,
      showInlineForm,
      inlineFormRequest,
      quickChatWorkspaceId,
    ]
  );

  const { archivingWorkspaceIssueLinks } = archive;
  const visibleWorkspaces = useMemo(
    () => workspaces?.filter((workspace) => !archivingWorkspaceIssueLinks.has(workspace.id)),
    [workspaces, archivingWorkspaceIssueLinks]
  );
  const errorMessage = errorWorkspaces?.message;
  const boardWorkspaces = useMemo<KanbanWorkspaces>(
    () => ({
      workspaces: visibleWorkspaces,
      unreadMailCounts: unreadMailCounts.data,
      isLoading: isLoadingWorkspaces,
      error: errorMessage === undefined ? null : { message: errorMessage },
      isFetching: isFetchingWorkspaces,
    }),
    [
      visibleWorkspaces,
      unreadMailCounts.data,
      isLoadingWorkspaces,
      errorMessage,
      isFetchingWorkspaces,
    ]
  );

  const boardIssues = useMemo<KanbanIssues>(
    () => ({ issues, issuesStatus, issuesError, isFetchingIssues }),
    [issues, issuesStatus, issuesError, isFetchingIssues]
  );

  return (
    <KanbanActionsContext value={actions}>
      <KanbanStateContext value={state}>
        <KanbanWorkspacesContext value={boardWorkspaces}>
          <KanbanIssuesContext value={boardIssues}>
            {children}
            {toggleRatchetingMutation.recipientPicker}
          </KanbanIssuesContext>
        </KanbanWorkspacesContext>
      </KanbanStateContext>
    </KanbanActionsContext>
  );
}
