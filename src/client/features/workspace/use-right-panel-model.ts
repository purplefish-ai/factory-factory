import { useCallback, useState } from 'react';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { useWorkspaceDetailQuery } from '@/client/data/use-workspace-detail-query';
import { useWorkspaceUnreadCounts } from '@/client/features/inbox';
import { useWorkspaceDrawer } from '@/client/hooks/use-workspace-drawer';
import { useRunsOrigin } from './automation-origin-panel';
import {
  getLogsGroupStatus,
  getSetupLogsStatus,
  getStreamingLogsStatus,
  isLogsBottomTab,
  type LogStatus,
  type LogsBottomTab,
} from './right-panel-logs';
import { resolveTopTab, type TopPanelTab } from './right-panel-state';
import { useLogStream } from './use-log-stream';
import { type TerminalTabs, useTerminalTabs } from './use-terminal-tabs';
import { type BottomPanelTab, useWorkspacePanel } from './workspace-panel-context';

/** Everything the right panel shows, and the commands its tabs run. */
export interface RightPanelModel {
  /** The compact drawer layout, with one pane shown at a time. */
  isMobile: boolean;
  /** The pane the compact layout shows. */
  mobilePanel: 'top' | 'bottom';

  /** The top tab to show (resolveTopTab), and the command that stores a choice. */
  activeTopTab: TopPanelTab;
  onTopTabChange: (tab: TopPanelTab) => void;
  projectId: string | undefined;
  unreadCount: number | undefined;
  periodicTaskId: string | null;
  /** An event-run workspace whose origin run is retained (or still loading). */
  hasEventOrigin: boolean;
  /** Whether the workspace has a Runs tab: a periodic task or an event origin. */
  hasRuns: boolean;
  /** False until the workspace loads, and for a child workspace. */
  isParentWorkspace: boolean;

  activeBottomTab: BottomPanelTab;
  onBottomTabChange: (tab: BottomPanelTab) => void;
  /** The log source the Logs tab opens: the one shown, or the last one shown. */
  lastLogsTab: LogsBottomTab;
  onOpenLogs: () => void;
  logStatuses: Record<LogsBottomTab, LogStatus>;
  logsGroupStatus: LogStatus;
  devLogsOutput: string;
  postRunLogsOutput: string;

  terminal: TerminalTabs;
  /** Whether the terminal pane is on screen; a hidden pane keeps its tabs. */
  isTerminalVisible: boolean;
}

/** The log source the Logs tab opens: the one shown, or the last one shown. */
function useLastLogsTab(activeBottomTab: BottomPanelTab): LogsBottomTab {
  const [lastLogsTab, setLastLogsTab] = useState<LogsBottomTab>(
    isLogsBottomTab(activeBottomTab) ? activeBottomTab : 'setup-logs'
  );
  if (isLogsBottomTab(activeBottomTab) && activeBottomTab !== lastLogsTab) {
    setLastLogsTab(activeBottomTab);
  }
  return isLogsBottomTab(activeBottomTab) ? activeBottomTab : lastLogsTab;
}

/**
 * Whether the bottom panel has been shown. The desktop panel always shows it;
 * the mobile drawer mounts it, and opens the terminal socket, on first use.
 */
function useBottomPanelOpened(isMobile: boolean, mobilePanel: 'top' | 'bottom'): boolean {
  const shown = !isMobile || mobilePanel === 'bottom';
  const [opened, setOpened] = useState(shown);
  if (shown && !opened) {
    setOpened(true);
  }
  return opened || shown;
}

/**
 * The right panel's state: the workspace panel context, the dev and post-run
 * log sockets, the terminal tabs, and the workspace, unread and init-status
 * queries, with the tab and status dots derived from them. Must be called
 * inside a `WorkspacePanelProvider`, which remounts the panel per workspace.
 */
export function useRightPanelModel(workspaceId: string): RightPanelModel {
  const { mobilePanel, activeBottomTab, setActiveBottomTab, storedTopTab, setActiveTopTab } =
    useWorkspacePanel();
  const isMobile = useWorkspaceDrawer();

  // One connection per log feeds both its status dot and its panel.
  const devLogs = useLogStream('/dev-logs', workspaceId, activeBottomTab === 'dev-logs');
  const postRunLogs = useLogStream(
    '/post-run-logs',
    workspaceId,
    activeBottomTab === 'post-run-logs'
  );

  // The tab bar and the terminal render from one state, so they change in the
  // same commit.
  const isTerminalVisible =
    activeBottomTab === 'terminal' && (!isMobile || mobilePanel === 'bottom');
  const bottomPanelOpened = useBottomPanelOpened(isMobile, mobilePanel);
  const terminal = useTerminalTabs({
    workspaceId,
    autoCreate: isTerminalVisible,
    connect: bottomPanelOpened,
  });

  const lastLogsTab = useLastLogsTab(activeBottomTab);

  const { data: workspace } = useWorkspaceDetailQuery(workspaceId);
  const unreadCounts = useWorkspaceUnreadCounts(workspace?.projectId);
  const periodicTaskId =
    (workspace as { periodicTaskId?: string | null } | undefined)?.periodicTaskId ?? null;
  const creationSource =
    (workspace as { creationSource?: string | null } | undefined)?.creationSource ?? null;
  // Child-workspace eligibility is unknown until the workspace query resolves.
  const isParentWorkspace = workspace !== undefined && creationSource !== 'CHILD_WORKSPACE';
  const { hasEventOrigin, hasRuns } = useRunsOrigin(workspaceId, workspace);

  const { data: initStatus } = trpc.workspace.getInitStatus.useQuery(
    { id: workspaceId },
    {
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === 'READY' ||
          status === 'FAILED' ||
          status === 'ARCHIVING' ||
          status === 'ARCHIVED'
          ? false
          : POLL_INTERVAL_MS.progress;
      },
    }
  );

  const onOpenLogs = useCallback(() => {
    setActiveBottomTab(lastLogsTab);
  }, [setActiveBottomTab, lastLogsTab]);

  const setupLogsStatus = getSetupLogsStatus(initStatus?.status);
  const devLogsStatus = getStreamingLogsStatus(devLogs);
  const postRunLogsStatus = getStreamingLogsStatus(postRunLogs);

  return {
    isMobile,
    mobilePanel,
    activeTopTab: resolveTopTab(storedTopTab, workspace, hasEventOrigin),
    onTopTabChange: setActiveTopTab,
    projectId: workspace?.projectId,
    unreadCount: unreadCounts.data?.[workspaceId],
    periodicTaskId,
    hasEventOrigin,
    hasRuns,
    isParentWorkspace,
    activeBottomTab,
    onBottomTabChange: setActiveBottomTab,
    lastLogsTab,
    onOpenLogs,
    logStatuses: {
      'setup-logs': setupLogsStatus,
      'dev-logs': devLogsStatus,
      'post-run-logs': postRunLogsStatus,
    },
    logsGroupStatus: getLogsGroupStatus({ setupLogsStatus, devLogsStatus, postRunLogsStatus }),
    devLogsOutput: devLogs.output,
    postRunLogsOutput: postRunLogs.output,
    terminal,
    isTerminalVisible,
  };
}
