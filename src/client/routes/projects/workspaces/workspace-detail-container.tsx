import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { trpc } from '@/client/data/trpc';
import {
  ChatSessionProvider,
  useChatSessionStore,
  useChatSessionSummary,
} from '@/client/features/chat';
import { useActiveChatRef } from '@/client/features/navigation';
import { getLiveSessionControlId } from '@/client/features/session-controls';
import {
  ArchiveGitLockDialog,
  useArchiveChildCount,
  useChatTranscriptPersistence,
  useWorkspacePanel,
} from '@/client/features/workspace';
import { getNewChatUnavailableReason } from '@/client/features/workspace/session-limit';
import { useAttentionVisit } from '@/client/hooks/use-attention-visit';
import { runInBackground } from '@/client/lib/background-task';
import {
  isWorkspaceArchiveIncomplete,
  isWorkspaceDoneOrMerged,
} from '@/client/lib/workspace-archive';
import { resolveWorkspaceFileLink } from '@/client/lib/workspace-file-links';
import { WORKSPACE_SWITCH_STATE } from '@/client/lib/workspace-navigation';
import { WorkspaceDetailHeaderSlot } from '@/client/routes/projects/workspaces/workspace-detail-header';
import { isSessionSummaryWorking } from '@/shared/session-runtime';
import { forgetResumeWorkspace } from './resume-workspace-storage';
import { useArchivedWorkspaceRedirect } from './use-archived-workspace-redirect';
import { useAutoFocusChatInput, useComposerFocusRequest } from './use-auto-focus-chat-input';
import { useSelectedSessionId } from './use-selected-session-id';
import { useSessionManagement, useWorkspaceData } from './use-workspace-detail';
import { useWorkspaceHasChanges } from './use-workspace-has-changes';
import { useWorkspaceInitStatus } from './use-workspace-init-status';
import { WorkspaceChat } from './workspace-chat-slot';
import type { ChatWorkspaceView } from './workspace-chat-view-model';
import {
  buildSessionSummariesById,
  getVisibleInitBanner,
  isProviderSubagentSessionReady,
} from './workspace-detail-container.utils';
import { WorkspaceDetailView } from './workspace-detail-view';

function linkedChatTarget(
  params: URLSearchParams,
  state: unknown,
  selectedSessionId: string | null,
  hasSavedPosition: boolean
) {
  if (!selectedSessionId || params.get('session') !== selectedSessionId) {
    return {};
  }
  return {
    requestId: params.get('request'),
    messageId: state === WORKSPACE_SWITCH_STATE && hasSavedPosition ? null : params.get('message'),
  };
}

export function WorkspaceDetailContainer() {
  const { slug = '', id: workspaceId = '' } = useParams<{ slug: string; id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { key: navigationKey, state } = useLocation();

  const {
    workspace,
    workspaceLoading,
    workspaceError,
    isFetchingWorkspace,
    refetchWorkspace,
    sessions,
    workspaceProvider,
    initialDbSessionId,
    maxSessions,
  } = useWorkspaceData({ workspaceId: workspaceId });
  // Only the error UI shows fetching.
  const isRetryingWorkspace = Boolean(workspaceError) && isFetchingWorkspace;

  const {
    rightPanelVisible,
    setRightPanelVisible,
    setActiveBottomTab,
    activeTabId,
    selectTab,
    tabs,
    openTab,
    openSubagentTab,
  } = useWorkspacePanel();

  const { workspaceInitStatus, isScriptFailed, setupWarningDismissed, dismissSetupWarning } =
    useWorkspaceInitStatus(workspaceId, workspace);
  useEffect(() => {
    const phase = workspaceInitStatus?.phase;
    if (phase === 'READY' || phase === 'ARCHIVED') {
      forgetResumeWorkspace(workspaceId);
    }
  }, [workspaceId, workspaceInitStatus?.phase]);

  // Both feed the selection effect's dependencies.
  const sessionIds = useMemo(() => sessions?.map((s) => s.id) ?? [], [sessions]);
  const activateLinkedChat = useCallback(() => selectTab('chat'), [selectTab]);
  const { selectedDbSessionId, setSelectedDbSessionId: selectSession } = useSelectedSessionId(
    workspaceId,
    initialDbSessionId ?? null,
    sessionIds,
    searchParams.get('session'),
    activateLinkedChat,
    navigationKey
  );
  const setSelectedDbSessionId = (id: string | null) => {
    selectSession(id);
    if (searchParams.has('session')) {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.delete('session');
          next.delete('request');
          next.delete('message');
          return next;
        },
        { replace: true }
      );
    }
  };
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archiveGitLockDialogOpen, setArchiveGitLockDialogOpen] = useState(false);

  const utils = trpc.useUtils();
  const childCount = useArchiveChildCount(
    { id: workspaceId, creationSource: workspace?.creationSource },
    archiveDialogOpen
  );

  // The chat session lives in ChatSessionProvider below. This component reads
  // only its summary, so streamed events do not re-render it or the layout.
  const chatSession = useChatSessionStore();
  const chat = useChatSessionSummary(chatSession);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerFocus = useComposerFocusRequest();

  // Summaries retain request metadata like snapshots do. Their consumers apply
  // canonical lifecycle precedence; the chat footer additionally requires a running prompt.
  const sessionSummariesById = buildSessionSummariesById({
    workspaceSummaries: workspace?.sessionSummaries,
    sessions,
    selectedSessionId: selectedDbSessionId,
    liveRuntime: chat.sessionRuntime,
    livePendingRequestType: chat.pendingRequestType,
    livePendingRequestId: chat.pendingRequestId,
    runtimeSessionId: chat.runtimeSessionId,
    chatConnected: chat.connected,
  });
  // The reducer keeps the previous session's queue during a switch until the new
  // session hydrates, so charge the queue to the session the chat state is
  // hydrated for; before hydration it belongs to no tab.
  const queuedMessageCount =
    chat.runtimeSessionId === null
      ? null
      : { sessionId: chat.runtimeSessionId, count: chat.queuedMessageCount };
  const workspaceRunning = Array.from(sessionSummariesById.values()).some(isSessionSummaryWorking);
  const selectedSessionControlId = getLiveSessionControlId(
    selectedDbSessionId,
    chat.connected && chat.controlsHydrated && chat.runtimeSessionId === selectedDbSessionId,
    chat.sessionRuntime
  );
  const hasChanges = useWorkspaceHasChanges(workspaceId, workspace, workspaceRunning);

  const {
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
  } = useSessionManagement({
    workspaceId: workspaceId,
    slug: slug,
    sessions,
    workspaceProvider,
    requestComposerFocus: composerFocus.requestFocus,
    selectedDbSessionId,
    setSelectedDbSessionId,
    onArchiveGitIndexLocked: () => setArchiveGitLockDialogOpen(true),
  });
  useArchivedWorkspaceRedirect({
    status: workspace?.status,
    slug,
    archivePending: archiveWorkspace.isPending,
  });

  const handleArchive = (removeGitIndexLock = false) => {
    archiveWorkspace.mutate(
      removeGitIndexLock ? { id: workspaceId, removeGitIndexLock: true } : { id: workspaceId }
    );
  };
  const handleArchiveRequest = () => {
    if (workspace && !workspaceRunning && isWorkspaceDoneOrMerged(workspace)) {
      // Only the project list receives live Git stats. Read them on click so
      // later edits or missing stats cannot bypass the archive warning.
      const summary = utils.workspace.listForProject
        .getData({ projectId: workspace.projectId })
        ?.workspaces.find((row) => row.id === workspaceId);
      if (summary?.gitStats?.hasUncommitted === false) {
        handleArchive();
        return;
      }
    }
    setArchiveDialogOpen(true);
  };

  const persistence = useChatTranscriptPersistence({
    workspaceId,
    sessionId: selectedDbSessionId,
    navigationKey,
  });
  const activeMainTab = tabs.find((tab) => tab.id === activeTabId);
  const chatTabActive = !activeMainTab || activeMainTab.type === 'chat';
  const linkedSession = searchParams.get('session');
  useAttentionVisit(
    workspace,
    selectedDbSessionId,
    navigationKey,
    chatTabActive && (!linkedSession || linkedSession === selectedDbSessionId)
  );
  const activeChat = useActiveChatRef();
  useLayoutEffect(() => {
    if (!activeChat || !chatTabActive) {
      return;
    }
    activeChat.current = selectedDbSessionId;
    return () => {
      activeChat.current = null;
    };
  }, [activeChat, chatTabActive, selectedDbSessionId]);
  const selectedSession = sessions?.find((session) => session.id === selectedDbSessionId);

  // The memoized chat content compares its view models by identity and the
  // transcript rows compare these callbacks, so a layout render does not
  // re-render the chat.
  const resolveWorkspaceChatFileLink = useCallback(
    (href: string) => resolveWorkspaceFileLink(href, workspace?.worktreePath),
    [workspace?.worktreePath]
  );
  const handleWorkspaceFileLink = useCallback(
    (path: string) => {
      openTab('file', path, path.split('/').pop() ?? path);
    },
    [openTab]
  );
  const viewSetupOutput = useCallback(() => {
    setActiveBottomTab('setup-logs');
    setRightPanelVisible(true);
  }, [setActiveBottomTab, setRightPanelVisible]);
  const runQuickActionInNewChat = useCallback(
    (name: string, prompt: string) => {
      runInBackground(handleQuickAction(name, prompt), "Couldn't run quick action.");
    },
    [handleQuickAction]
  );
  const retryAvailability = workspaceInitStatus?.retryAvailability;
  const initBanner = getVisibleInitBanner(workspaceInitStatus?.chatBanner, setupWarningDismissed);
  const newChatUnavailableReason = getNewChatUnavailableReason({
    sessions,
    maxSessions,
    isCreatingSession: createSession.isPending,
    isDeletingSession: deleteSession.isPending,
    hasWorktreePath: Boolean(workspace?.worktreePath),
  });
  const chatWorkspace = useMemo<ChatWorkspaceView>(
    () => ({
      workspaceId,
      retryAvailability,
      initBanner,
      isScriptFailed,
      onViewSetupOutput: viewSetupOutput,
      resolveFileLink: resolveWorkspaceChatFileLink,
      onFileLink: handleWorkspaceFileLink,
      onOpenSubagent: openSubagentTab,
      onRunQuickActionInNewChat: runQuickActionInNewChat,
      newChatUnavailableReason,
    }),
    [
      workspaceId,
      retryAvailability,
      initBanner,
      isScriptFailed,
      viewSetupOutput,
      resolveWorkspaceChatFileLink,
      handleWorkspaceFileLink,
      openSubagentTab,
      runQuickActionInNewChat,
      newChatUnavailableReason,
    ]
  );

  useAutoFocusChatInput({
    workspaceLoading,
    workspace,
    selectedDbSessionId,
    activeTabId,
    loadingSession: chat.loadingSession,
    connected: chat.connected,
    runtimeSessionId: chat.runtimeSessionId,
    focusRequest: composerFocus.request,
    inputRef,
  });

  return (
    <>
      {workspace && (
        <WorkspaceDetailHeaderSlot
          attentionChatId={chatTabActive ? selectedDbSessionId : null}
          workspace={workspace}
          workspaceId={workspaceId}
          availableIdes={availableIdes}
          preferredIde={preferredIde}
          openInIde={openInIde}
          archivePending={archiveWorkspace.isPending}
          onArchiveRequest={handleArchiveRequest}
          handleQuickAction={handleQuickAction}
          running={workspaceRunning}
          isCreatingSession={createSession.isPending}
          hasChanges={hasChanges}
        />
      )}
      <ChatSessionProvider store={chatSession} dbSessionId={selectedDbSessionId}>
        <WorkspaceDetailView
          workspaceState={{
            workspace,
            workspaceError,
            isFetchingWorkspace: isRetryingWorkspace,
            refetchWorkspace,
            workspaceId,
            handleBackToWorkspaces: () => {
              runInBackground(
                Promise.resolve(navigate(`/projects/${slug}/workspaces`)),
                "Couldn't open workspace list."
              );
            },
            isScriptFailed,
            workspaceInitStatus,
            setupWarningDismissed,
            dismissSetupWarning,
          }}
          header={{
            archivePending: archiveWorkspace.isPending,
            handleQuickAction,
            isCreatingSession: createSession.isPending,
          }}
          sessionTabs={{
            sessions,
            workspaceProvider,
            selectedDbSessionId,
            selectedSessionReady: isProviderSubagentSessionReady(selectedDbSessionId),
            selectedSessionControlId,
            selectedSessionControlRuntimeId: chat.sessionRuntime.work?.controlRuntimeId,
            sessionSummariesById,
            queuedMessageCount,
            isDeletingSession: deleteSession.isPending,
            handleSelectSession,
            handleNewChat,
            handleCloseChatSession: (sessionId: string) => {
              persistence.clearSession(sessionId);
              handleCloseSession(sessionId);
            },
            handleRestartSession: chatSession.restartSession,
            isRestartingSession: chat.isRestartingSession,
            handleOpenSubagentTab: openSubagentTab,
            maxSessions,
            hasWorktreePath: Boolean(workspace?.worktreePath),
          }}
          chatTabActive={chatTabActive}
          chat={
            <WorkspaceChat
              workspace={chatWorkspace}
              sessionId={selectedDbSessionId}
              sessionName={selectedSession?.name}
              claudeAccountId={selectedSession?.claudeAccountId}
              codexAccountId={selectedSession?.codexAccountId}
              inputRef={inputRef}
              issueAutoStart={workspace?.creationSource === 'GITHUB_ISSUE'}
              active={chatTabActive}
              position={persistence}
              navigationKey={navigationKey}
              {...linkedChatTarget(
                searchParams,
                state,
                selectedDbSessionId,
                persistence.initialPosition !== null
              )}
            />
          }
          resumeQueuedMessages={chatSession.resumeQueuedMessages}
          rightPanelVisible={rightPanelVisible}
          setRightPanelVisible={setRightPanelVisible}
          archiveDialog={{
            open: archiveDialogOpen,
            setOpen: setArchiveDialogOpen,
            childCount,
            archiveIncomplete: isWorkspaceArchiveIncomplete(workspace),
            onConfirm: () => handleArchive(),
          }}
        />
      </ChatSessionProvider>
      <ArchiveGitLockDialog
        open={archiveGitLockDialogOpen}
        onOpenChange={setArchiveGitLockDialogOpen}
        onRetry={() => handleArchive()}
        onRemoveLockAndArchive={() => handleArchive(true)}
        isPending={archiveWorkspace.isPending}
      />
    </>
  );
}
