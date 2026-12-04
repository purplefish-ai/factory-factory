import { TerminalOutputStream } from '@/client/lib/terminal-output-stream';
import type { RightPanelModel } from './use-right-panel-model';
import type { TerminalTabs } from './use-terminal-tabs';

const noop = () => undefined;

/** Terminal tabs without a socket; commands do nothing unless overridden. */
export function terminalTabsFixture(overrides: Partial<TerminalTabs> = {}): TerminalTabs {
  const streams = new Map<string, TerminalOutputStream>();
  return {
    tabs: [],
    activeTabId: null,
    connected: true,
    selectTab: noop,
    closeTab: noop,
    newTab: noop,
    sendInput: noop,
    resize: noop,
    getOutputStream: (tabId) => {
      let stream = streams.get(tabId);
      if (!stream) {
        stream = new TerminalOutputStream();
        streams.set(tabId, stream);
      }
      return stream;
    },
    ...overrides,
  };
}

/** A desktop right panel showing Changes above the setup log, with every log connected. */
export function rightPanelModelFixture(overrides: Partial<RightPanelModel> = {}): RightPanelModel {
  return {
    isMobile: false,
    mobilePanel: 'top',
    activeTopTab: 'changes',
    onTopTabChange: noop,
    projectId: 'project-1',
    unreadCount: undefined,
    periodicTaskId: null,
    hasEventOrigin: false,
    hasRuns: false,
    isParentWorkspace: true,
    activeBottomTab: 'setup-logs',
    onBottomTabChange: noop,
    lastLogsTab: 'setup-logs',
    onOpenLogs: noop,
    logStatuses: { 'setup-logs': 'success', 'dev-logs': 'success', 'post-run-logs': 'success' },
    logsGroupStatus: 'success',
    devLogsOutput: '',
    postRunLogsOutput: '',
    terminal: terminalTabsFixture(),
    isTerminalVisible: false,
    ...overrides,
  };
}
