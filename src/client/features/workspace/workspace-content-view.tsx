import type { inferRouterOutputs } from '@trpc/server';
import { memo } from 'react';
import type { ReactNode } from 'react';
import { StatusCallout } from '@/client/components/status-callout';
import type { AppRouter } from '@/client/data/trpc';
import type { SessionAccountChoice } from '@/client/features/session-selection';
import type { WorkspaceSessionRuntimeSummary } from '@/client/lib/session-tab-runtime';
import { MainViewContent } from './main-view-content';
import { MainViewTabBar } from './main-view-tab-bar';
import { ProviderHistoryAction } from './provider-history-action';
import type { SessionQueuedMessageCount } from './session-close-guard';
import { useWorkspacePanelActions } from './workspace-panel-context';

// =============================================================================
// Types
// =============================================================================

type RouterOutputs = inferRouterOutputs<AppRouter>;
type Session = RouterOutputs['session']['listSessions'][number];

export interface WorkspaceContentViewProps {
  workspaceId: string;
  sessions: Session[] | undefined;
  workspaceProvider?: Session['provider'];
  selectedSessionId: string | null;
  sessionSummariesById: ReadonlyMap<string, WorkspaceSessionRuntimeSummary>;
  /** Unsent queued messages and their session; closing that tab discards them. */
  queuedMessageCount?: SessionQueuedMessageCount | null;
  isCreatingSession: boolean;
  isDeletingSession: boolean;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: (account?: SessionAccountChoice) => void;
  onCloseSession: (sessionId: string) => void;
  onRestartSession?: () => void;
  /** A restart of the selected chat is in flight. */
  isRestartingSession?: boolean;
  children: ReactNode;
  /** Route-owned recovery content for workspaces without a session. */
  emptyState?: ReactNode;
  /** Maximum sessions allowed per workspace */
  maxSessions?: number;
  /** Whether the workspace has a worktree path (required for sessions) */
  hasWorktreePath: boolean;
}

// =============================================================================
// Component
// =============================================================================

/**
 * WorkspaceContentView handles the conditional rendering between:
 * - Empty state prompt (when no sessions exist yet)
 * - Session tab bar + chat content (when sessions exist)
 *
 * This extraction reduces cognitive complexity in the main page component.
 */
export const WorkspaceContentView = memo(function WorkspaceContentView({
  workspaceId,
  sessions,
  workspaceProvider,
  selectedSessionId,
  sessionSummariesById,
  queuedMessageCount,
  isCreatingSession,
  isDeletingSession,
  onSelectSession,
  onCreateSession,
  onCloseSession,
  onRestartSession,
  isRestartingSession = false,
  children,
  emptyState,
  maxSessions,
  hasWorktreePath,
}: WorkspaceContentViewProps) {
  const hasNoSessions = sessions?.length === 0;
  const { openTab, selectTab } = useWorkspacePanelActions();

  // Always show tab bar (with "+" button), but render empty state content when no sessions exist
  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Tab bar - flex-shrink-0 ensures it stays visible */}
      <div className="flex shrink-0 items-center border-b">
        <MainViewTabBar
          className="min-w-0 flex-1"
          workspaceId={workspaceId}
          sessions={sessions}
          workspaceProvider={workspaceProvider}
          currentSessionId={selectedSessionId}
          queuedMessageCount={queuedMessageCount}
          sessionSummariesById={sessionSummariesById}
          onSelectSession={onSelectSession}
          onCreateSession={onCreateSession}
          onCloseSession={onCloseSession}
          onRestartSession={onRestartSession}
          isRestartingSession={isRestartingSession}
          isCreatingSession={isCreatingSession}
          onSelectClosedSession={(sessionId) => {
            // Use a generic label - the tab will show the archive icon
            openTab('closed-session', sessionId, 'History');
          }}
          disabled={isCreatingSession || isDeletingSession || !hasWorktreePath}
          maxSessions={maxSessions}
        />
        {hasWorktreePath && (
          <ProviderHistoryAction
            key={workspaceId}
            workspaceId={workspaceId}
            defaultProvider={sessions?.[0]?.provider ?? workspaceProvider}
            onOpened={(sessionId) => {
              onSelectSession(sessionId);
              selectTab('chat');
            }}
          />
        )}
      </div>

      {/* Setup recovery must remain visible even when a file or diff tab hides chat. */}
      {hasNoSessions && emptyState}

      {/* Main View Content */}
      <MainViewContent workspaceId={workspaceId} className="flex-1 min-h-0">
        {hasNoSessions ? (
          emptyState ? null : (
            <div className="flex flex-col items-center justify-center h-full p-8">
              <div className="max-w-md w-full space-y-6 text-center">
                <div className="space-y-2">
                  <h2 className="text-2xl font-semibold">Start a session</h2>
                  <p className="text-muted-foreground">
                    Click the + button above to start a new chat session in this workspace.
                  </p>
                </div>

                {!hasWorktreePath && (
                  <StatusCallout tone="warning" className="text-left">
                    Workspace is initializing… Please wait for the worktree to be created.
                  </StatusCallout>
                )}
              </div>
            </div>
          )
        ) : (
          children
        )}
      </MainViewContent>
    </div>
  );
});
