import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { useWorkspaceDetailQuery } from '@/client/data/use-workspace-detail-query';
import { useUserSettings } from '@/client/data/user-settings-queries';
import { getLiveWorkspaceSnapshot } from '@/client/data/workspace-queries';
import { useSessionCollectionCommands } from '@/client/features/chat';
import type { SessionAccountChoice } from '@/client/features/session-selection';
import { useWorkspaceArchiveCommand } from '@/client/features/workspace';
import { useLatestRef, useStableCallback } from '@/client/hooks/use-stable-callback';
import { runInBackground } from '@/client/lib/background-task';
import { isArchiveGitIndexLockedError } from '@/client/lib/workspace-archive';
import { useWorkspaceIdeActions } from '@/client/routes/projects/workspaces/use-workspace-ide-actions';
import { useWorkspaceSessions } from '@/client/routes/projects/workspaces/use-workspace-sessions';
import {
  resolveExplicitSessionProvider,
  resolveProviderSelection,
  type SessionProviderValue,
} from '@/lib/session-provider-selection';

function showArchiveError(error: unknown, onGitLocked: () => void) {
  if (isArchiveGitIndexLockedError(error)) {
    onGitLocked();
    return;
  }
  const message =
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
      ? error.message
      : "Couldn't archive workspace.";
  toast.error(message || "Couldn't archive workspace.");
}

// =============================================================================
// Helpers
// =============================================================================

// =============================================================================
// useWorkspaceData - Fetches workspace and session data
// =============================================================================

interface UseWorkspaceDataOptions {
  workspaceId: string;
}

export function useWorkspaceData({ workspaceId }: UseWorkspaceDataOptions) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();

  const {
    data: workspace,
    isLoading: workspaceLoading,
    error: workspaceError,
    isFetching: isFetchingWorkspace,
    refetch: refetchWorkspace,
  } = useWorkspaceDetailQuery(workspaceId);

  // Expose invalidate function for external triggers (e.g., when session stops running)
  const invalidateWorkspace = useCallback(() => {
    runInBackground(utils.workspace.get.invalidate({ id: workspaceId }));
  }, [utils, workspaceId]);

  // Sync PR status from GitHub on page load (if workspace has a PR)
  const syncPRStatus = trpc.workspace.syncPRStatus.useMutation({
    // Runs at most once per page load (hasSyncedRef below), so the fallback
    // toast reports a failure without repeating on every poll.
    meta: { errorToast: "Couldn't sync pull request status." },
    onSuccess: () => {
      // The sync publishes PR facts to the snapshot stream, whose deltas update
      // a streamed workspace's detail; refetch only detail the stream does not
      // carry, such as an archived workspace or one opened while disconnected.
      if (!getLiveWorkspaceSnapshot(queryClient, workspaceId)) {
        runInBackground(utils.workspace.get.invalidate({ id: workspaceId }));
      }
    },
  });

  // Sync PR status once when workspace loads with a PR URL. Page loads are
  // automatic, so the refresh is unforced and respects the server throttles.
  const hasSyncedRef = useRef(false);
  useEffect(() => {
    if (workspace?.prs.length && !hasSyncedRef.current && !syncPRStatus.isPending) {
      hasSyncedRef.current = true;
      syncPRStatus.mutate({ workspaceId, force: false });
    }
  }, [workspace?.prs.length, workspaceId, syncPRStatus]);

  const { data: sessions } = useWorkspaceSessions(workspaceId);

  const { data: maxSessions } = trpc.session.getMaxSessionsPerWorkspace.useQuery();

  const workspaceDefault = resolveExplicitSessionProvider(
    resolveProviderSelection(workspace?.defaultSessionProvider)
  );
  const { data: settings } = useUserSettings({ enabled: workspaceDefault === undefined });
  const workspaceProvider = workspaceDefault ?? settings?.defaultSessionProvider;
  const firstSession = sessions?.[0];
  // Database record ID for the first session
  const initialDbSessionId = firstSession?.id;

  return {
    workspace,
    workspaceLoading,
    workspaceError,
    isFetchingWorkspace,
    refetchWorkspace,
    sessions,
    workspaceProvider,
    initialDbSessionId,
    maxSessions,
    invalidateWorkspace,
  };
}

// =============================================================================
// useSessionManagement - Handles session CRUD operations
// =============================================================================

interface UseSessionManagementOptions {
  workspaceId: string;
  slug: string;
  sessions: ReturnType<typeof useWorkspaceData>['sessions'];
  workspaceProvider?: SessionProviderValue;
  /** Focuses the composer once the chat the user opened or created can take input. */
  requestComposerFocus: () => void;
  selectedDbSessionId: string | null;
  setSelectedDbSessionId: (id: string | null) => void;
  onArchiveGitIndexLocked: () => void;
}

/** Minimal mutation interface exposing only the properties we use */
interface MutationLike<TInput, TOutput = unknown, TError = unknown> {
  mutate: (
    input: TInput,
    options?: { onSuccess?: (data: TOutput) => void; onError?: (error: TError) => void }
  ) => void;
  isPending: boolean;
}

interface AvailableIde {
  id: string;
  name: string;
}

/** Explicit return type to avoid TypeScript portability issues with internal tRPC types */
export interface UseSessionManagementReturn {
  createSession: MutationLike<
    {
      workspaceId: string;
      workflow: string;
      model?: string;
      claudeAccountId?: string;
      codexAccountId?: string;
      reasoningEffort?: string | null;
      planModeEnabled?: boolean;
      name: string;
      provider?: SessionProviderValue;
      initialMessage?: string;
      initialPrompt?: string;
    },
    { id: string }
  >;
  deleteSession: MutationLike<{ id: string }>;
  archiveWorkspace: MutationLike<{ id: string; removeGitIndexLock?: true }>;
  openInIde: MutationLike<{ id: string }>;
  availableIdes: AvailableIde[];
  preferredIde: string;
  handleSelectSession: (dbSessionId: string) => void;
  handleCloseSession: (dbSessionId: string) => void;
  handleNewChat: (account?: SessionAccountChoice) => void;
  handleQuickAction: (name: string, prompt: string) => Promise<void>;
}

export function useSessionManagement({
  workspaceId,
  slug,
  sessions,
  workspaceProvider,
  requestComposerFocus,
  selectedDbSessionId,
  setSelectedDbSessionId,
  onArchiveGitIndexLocked,
}: UseSessionManagementOptions): UseSessionManagementReturn {
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  // The hook does not rely on its caller remounting per workspace.
  const activeWorkspaceRef = useLatestRef(workspaceId);
  const {
    createSession,
    deleteSession,
    createChat: handleNewChat,
    createQuickActionAsync,
  } = useSessionCollectionCommands({
    workspaceId,
    sessions,
    workspaceProvider,
    onCreated: (session, originatingWorkspaceId, kind) => {
      if (activeWorkspaceRef.current !== originatingWorkspaceId) {
        return;
      }
      setSelectedDbSessionId(session.id);
      if (kind === 'chat') {
        requestComposerFocus();
      }
    },
  });
  // The command closes over per-render mutation results. The memoized composer
  // and right panel receive it, so keep its identity stable.
  const handleQuickAction = useStableCallback(createQuickActionAsync);

  const archiveLifetime = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    archiveLifetime.current = Symbol(`${workspaceId}/${slug}`);
    return () => {
      archiveLifetime.current = null;
    };
  }, [workspaceId, slug]);
  const handleArchiveFailure = (
    error: unknown,
    isCurrent: boolean,
    onError: ((error: unknown) => void) | undefined
  ) => {
    showArchiveError(error, isCurrent ? onArchiveGitIndexLocked : () => undefined);
    if (isCurrent) {
      onError?.(error);
    }
  };
  const archiveCommand = useWorkspaceArchiveCommand();
  const archiveMutate = useStableCallback<
    Parameters<UseSessionManagementReturn['archiveWorkspace']['mutate']>,
    undefined
  >((input, options) => {
    const originatingLifetime = archiveLifetime.current;
    const projectId = utils.workspace.get.getData({ id: input.id })?.projectId;
    void archiveCommand.archiveWorkspace({ ...input, projectId }).then((outcomes) => {
      const outcome = outcomes[0];
      if (!outcome) {
        return;
      }
      const isCurrent = archiveLifetime.current === originatingLifetime;
      if (outcome.success) {
        if (!isCurrent) {
          return;
        }
        void navigate(slug ? `/projects/${slug}/workspaces` : '/projects', { replace: true });
        options?.onSuccess?.(undefined);
        return;
      }
      handleArchiveFailure(outcome.error, isCurrent, options?.onError);
    });
  });
  const archiveWorkspace = useMemo<UseSessionManagementReturn['archiveWorkspace']>(
    () => ({ isPending: archiveCommand.isArchiving, mutate: archiveMutate }),
    [archiveCommand.isArchiving, archiveMutate]
  );
  const { openInIde, availableIdes, preferredIde } = useWorkspaceIdeActions();

  const handleSelectSession = useCallback(
    (dbSessionId: string) => {
      // Only update the selected session ID here.
      // The WebSocket connection is keyed by dbSessionId, so changing it will
      // automatically reconnect and load the correct session.
      setSelectedDbSessionId(dbSessionId);
      requestComposerFocus();
    },
    [requestComposerFocus, setSelectedDbSessionId]
  );

  const handleCloseSession = useStableCallback((dbSessionId: string) => {
    if (!sessions || sessions.length === 0) {
      return;
    }

    const sessionIndex = sessions.findIndex((s) => s.id === dbSessionId);
    if (sessionIndex === -1) {
      return;
    }

    const isSelectedSession = dbSessionId === selectedDbSessionId;
    deleteSession.mutate({ id: dbSessionId });

    if (isSelectedSession && sessions.length > 1) {
      // Select the next or previous session
      // The WebSocket will automatically reconnect and load the new session
      const nextSession = sessions[sessionIndex + 1] ?? sessions[sessionIndex - 1];
      setSelectedDbSessionId(nextSession?.id ?? null);
    } else if (sessions.length === 1) {
      // No more sessions - clear selection
      setSelectedDbSessionId(null);
    }
  });

  return {
    createSession,
    deleteSession,
    archiveWorkspace,
    openInIde,
    availableIdes,
    preferredIde,
    handleSelectSession,
    handleCloseSession,
    handleNewChat,
    handleQuickAction,
  };
}
