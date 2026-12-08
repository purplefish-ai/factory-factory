import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useState } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { Loading } from '@/client/components/loading';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import { isNotFoundError } from '@/client/components/query-state';
import { ErrorBoundary } from '@/client/error-boundary';
import type { SubagentSelection } from '@/client/features/subagents';
import { type ArchiveChildCount, ArchiveWorkspaceDialog } from '@/client/features/workspace';
import { RightPanel } from '@/client/features/workspace/right-panel';
import type { SessionQueuedMessageCount } from '@/client/features/workspace/session-close-guard';
import { WorkspaceContentView } from '@/client/features/workspace/workspace-content-view';
import { useWorkspaceDrawer } from '@/client/hooks/use-workspace-drawer';
import type { WorkspaceSessionRuntimeSummary } from '@/client/lib/session-tab-runtime';
import { WorkspaceToolsDrawer } from '@/client/routes/projects/workspaces/workspace-tools-drawer';
import { Button } from '@/components/ui/button';
import { ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { SessionlessSetupFailure } from './sessionless-setup-failure';
import type { useSessionManagement, useWorkspaceData } from './use-workspace-detail';
import type { useWorkspaceInitStatus } from './use-workspace-init-status';
import { getVisibleInitBanner } from './workspace-detail-container.utils';
import { ArchivingOverlay, ScriptFailedBanner, SetupProgressBanner } from './workspace-overlays';
import { WorkspaceSidePanel } from './workspace-side-panel';

const TAKE_SCREENSHOTS_PROMPT =
  'Take a screenshot of the workspace dev app using Playwright MCP tools. Read factory-factory.json for the scripts.run command, pick a free port, replace {port}, and start the dev server in the background. Once ready, determine the most relevant screen and save a screenshot to .factory-factory/screenshots/ with a descriptive filename.';

type WorkspaceData = ReturnType<typeof useWorkspaceData>;

interface WorkspaceStateProps {
  workspace: WorkspaceData['workspace'];
  workspaceError: WorkspaceData['workspaceError'];
  isFetchingWorkspace: boolean;
  refetchWorkspace: WorkspaceData['refetchWorkspace'];
  workspaceId: string;
  handleBackToWorkspaces: () => void;
  isScriptFailed: boolean;
  workspaceInitStatus: ReturnType<typeof useWorkspaceInitStatus>['workspaceInitStatus'];
  setupWarningDismissed: boolean | null;
  dismissSetupWarning: () => void;
}

interface HeaderProps {
  archivePending: boolean;
  handleQuickAction: ReturnType<typeof useSessionManagement>['handleQuickAction'];
  isCreatingSession: boolean;
}

interface SessionTabsProps {
  sessions: ReturnType<typeof useWorkspaceData>['sessions'];
  workspaceProvider?: ReturnType<typeof useWorkspaceData>['workspaceProvider'];
  selectedDbSessionId: string | null;
  selectedSessionReady: boolean;
  selectedSessionControlId?: string;
  selectedSessionControlRuntimeId?: string;
  sessionSummariesById: ReadonlyMap<string, WorkspaceSessionRuntimeSummary>;
  /** Unsent queued messages and their session; closing that tab discards them. */
  queuedMessageCount?: SessionQueuedMessageCount | null;
  isDeletingSession: boolean;
  handleSelectSession: ReturnType<typeof useSessionManagement>['handleSelectSession'];
  handleNewChat: ReturnType<typeof useSessionManagement>['handleNewChat'];
  handleCloseChatSession: ReturnType<typeof useSessionManagement>['handleCloseSession'];
  handleRestartSession: () => void;
  isRestartingSession: boolean;
  handleOpenSubagentTab: (selection: SubagentSelection) => void;
  maxSessions: ReturnType<typeof useWorkspaceData>['maxSessions'];
  hasWorktreePath: boolean;
}

interface ArchiveDialogProps {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  childCount: ArchiveChildCount;
  archiveIncomplete: boolean;
  onConfirm: () => void;
}

export interface WorkspaceDetailViewProps {
  workspaceState: WorkspaceStateProps;
  header: HeaderProps;
  sessionTabs: SessionTabsProps;
  chatTabActive: boolean;
  /** The selected session's chat, shown in the chat tab. */
  chat: ReactNode;
  resumeQueuedMessages: () => void;
  rightPanelVisible: boolean;
  setRightPanelVisible: (visible: boolean) => void;
  archiveDialog: ArchiveDialogProps;
}

function ScriptBanner({
  workspaceId,
  isScriptFailed,
  workspaceInitStatus,
  setupWarningDismissed,
  dismissSetupWarning,
  resumeQueuedMessages,
}: {
  workspaceId: string;
  isScriptFailed: boolean;
  workspaceInitStatus: WorkspaceStateProps['workspaceInitStatus'];
  setupWarningDismissed: boolean | null;
  dismissSetupWarning: () => void;
  resumeQueuedMessages: () => void;
}) {
  const visibleBanner = getVisibleInitBanner(
    workspaceInitStatus?.chatBanner,
    setupWarningDismissed
  );
  if (isScriptFailed && visibleBanner) {
    return (
      <ScriptFailedBanner
        retryAvailability={workspaceInitStatus?.retryAvailability}
        workspaceId={workspaceId}
        archiveIncomplete={workspaceInitStatus?.archiveIncomplete}
        initErrorMessage={workspaceInitStatus?.initErrorMessage ?? null}
        initOutput={workspaceInitStatus?.initOutput ?? null}
        showPlay={visibleBanner.showPlay}
        onPlay={resumeQueuedMessages}
        showDismiss={visibleBanner.showDismiss}
        onDismiss={dismissSetupWarning}
      />
    );
  }
  return null;
}

/**
 * The workspace layout around the chat. Streamed chat events do not reach it:
 * the chat reads its session from `ChatSessionProvider` (see the container).
 */
export function WorkspaceDetailView({
  workspaceState,
  header,
  sessionTabs,
  chatTabActive,
  chat,
  resumeQueuedMessages,
  rightPanelVisible,
  setRightPanelVisible,
  archiveDialog,
}: WorkspaceDetailViewProps) {
  const isMobile = useWorkspaceDrawer();
  const [isTakingScreenshots, setIsTakingScreenshots] = useState(false);
  const selectedSessionIndex =
    sessionTabs.sessions?.findIndex((session) => session.id === sessionTabs.selectedDbSessionId) ??
    -1;
  const selectedSession =
    selectedSessionIndex >= 0 ? sessionTabs.sessions?.[selectedSessionIndex] : undefined;
  const selectedSessionName = selectedSession
    ? selectedSession.name?.trim() || `Session ${selectedSessionIndex + 1}`
    : null;

  const handleTakeScreenshots = useCallback(async () => {
    setIsTakingScreenshots(true);
    try {
      await header.handleQuickAction('Take Screenshots', TAKE_SCREENSHOTS_PROMPT);
    } catch {
      // The session mutation reports the error to the user.
    } finally {
      setIsTakingScreenshots(false);
    }
  }, [header.handleQuickAction]);

  const handleOpenSubagent = useCallback(
    (selection: SubagentSelection) => {
      if (
        !(selectedSessionName && sessionTabs.selectedDbSessionId) ||
        selection.parentSessionId !== sessionTabs.selectedDbSessionId
      ) {
        return;
      }
      sessionTabs.handleOpenSubagentTab({
        ...selection,
        parentSessionName: selectedSessionName,
      });
      if (isMobile) {
        setRightPanelVisible(false);
      }
    },
    [
      isMobile,
      selectedSessionName,
      setRightPanelVisible,
      sessionTabs.handleOpenSubagentTab,
      sessionTabs.selectedDbSessionId,
    ]
  );

  const { workspaceError, workspaceInitStatus } = workspaceState;
  const setupProgress =
    workspaceInitStatus?.phase === 'RUNNING_INIT_SCRIPT' &&
    (!chatTabActive || sessionTabs.sessions?.length === 0)
      ? workspaceInitStatus.chatBanner
      : null;
  const retryWorkspace = () => {
    void workspaceState.refetchWorkspace();
  };
  // Only a NOT_FOUND answer means the workspace is gone; any other failure
  // keeps cached detail on screen, or offers Retry when there is none.
  if (isNotFoundError(workspaceError)) {
    return (
      <EmptyState
        icon={WarningCircleIcon}
        title="Workspace not found"
        description="It may have been archived or deleted."
        action={
          <Button variant="outline" onClick={workspaceState.handleBackToWorkspaces}>
            Workspaces
          </Button>
        }
        className="h-full"
      />
    );
  }

  if (!workspaceState.workspace) {
    return workspaceError ? (
      <QueryErrorState
        title="Couldn't load workspace"
        error={workspaceError}
        onRetry={retryWorkspace}
        isRetrying={workspaceState.isFetchingWorkspace}
        className="h-full"
      />
    ) : (
      <Loading message="Loading workspace…" />
    );
  }

  const mainContent = (
    <div className="h-full flex flex-col min-w-0">
      <WorkspaceContentView
        workspaceId={workspaceState.workspaceId}
        sessions={sessionTabs.sessions}
        workspaceProvider={sessionTabs.workspaceProvider}
        selectedSessionId={sessionTabs.selectedDbSessionId}
        sessionSummariesById={sessionTabs.sessionSummariesById}
        queuedMessageCount={sessionTabs.queuedMessageCount}
        isCreatingSession={header.isCreatingSession}
        isDeletingSession={sessionTabs.isDeletingSession}
        onSelectSession={sessionTabs.handleSelectSession}
        onCreateSession={sessionTabs.handleNewChat}
        onCloseSession={sessionTabs.handleCloseChatSession}
        onRestartSession={sessionTabs.handleRestartSession}
        isRestartingSession={sessionTabs.isRestartingSession}
        maxSessions={sessionTabs.maxSessions}
        hasWorktreePath={sessionTabs.hasWorktreePath}
        emptyState={
          workspaceState.workspaceInitStatus?.phase === 'BLOCKED_FAILED' ? (
            <SessionlessSetupFailure
              retryAvailability={workspaceState.workspaceInitStatus.retryAvailability}
              workspaceId={workspaceState.workspaceId}
              archiveIncomplete={workspaceState.workspaceInitStatus.archiveIncomplete}
              banner={workspaceState.workspaceInitStatus.chatBanner}
              errorMessage={workspaceState.workspaceInitStatus.initErrorMessage}
            />
          ) : undefined
        }
      >
        {chat}
      </WorkspaceContentView>
    </div>
  );

  const rightPanel = (
    <ErrorBoundary
      variant="compact"
      title="Couldn't show the workspace tools"
      showRetry
      resetKey={`${workspaceState.workspaceId}:${sessionTabs.selectedDbSessionId ?? ''}`}
    >
      <RightPanel
        workspaceId={workspaceState.workspaceId}
        isTakingScreenshots={isTakingScreenshots}
        onTakeScreenshots={handleTakeScreenshots}
        selectedSessionId={sessionTabs.selectedDbSessionId}
        selectedSessionName={selectedSessionName}
        selectedSessionReady={sessionTabs.selectedSessionReady}
        selectedSessionControlId={sessionTabs.selectedSessionControlId}
        selectedSessionControlRuntimeId={sessionTabs.selectedSessionControlRuntimeId}
        onOpenSubagent={handleOpenSubagent}
      />
    </ErrorBoundary>
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {header.archivePending && <ArchivingOverlay />}

      {workspaceError ? (
        <QueryRefreshError
          title="Couldn't refresh workspace"
          error={workspaceError}
          onRetry={retryWorkspace}
          isRetrying={workspaceState.isFetchingWorkspace}
        />
      ) : null}

      <ScriptBanner
        workspaceId={workspaceState.workspaceId}
        isScriptFailed={workspaceState.isScriptFailed}
        workspaceInitStatus={workspaceState.workspaceInitStatus}
        setupWarningDismissed={workspaceState.setupWarningDismissed}
        dismissSetupWarning={workspaceState.dismissSetupWarning}
        resumeQueuedMessages={resumeQueuedMessages}
      />

      {setupProgress && <SetupProgressBanner message={setupProgress.message} />}

      {isMobile ? (
        <>
          <div className="flex-1 min-h-0">{mainContent}</div>
          <WorkspaceToolsDrawer open={rightPanelVisible} onOpenChange={setRightPanelVisible}>
            {rightPanel}
          </WorkspaceToolsDrawer>
        </>
      ) : (
        <ResizablePanelGroup
          direction="horizontal"
          className="flex-1 overflow-hidden"
          autoSaveId="workspace-main-panel"
        >
          {/* NOTE: react-resizable-panels v4+ changed its API to use percentage strings. */}
          <ResizablePanel id="workspace-chat" defaultSize="70%" minSize="30%">
            {mainContent}
          </ResizablePanel>

          <WorkspaceSidePanel visible={rightPanelVisible}>{rightPanel}</WorkspaceSidePanel>
        </ResizablePanelGroup>
      )}

      <ArchiveWorkspaceDialog
        open={archiveDialog.open}
        onOpenChange={archiveDialog.setOpen}
        childCount={archiveDialog.childCount}
        archiveIncomplete={archiveDialog.archiveIncomplete}
        onConfirm={archiveDialog.onConfirm}
      />
    </div>
  );
}
