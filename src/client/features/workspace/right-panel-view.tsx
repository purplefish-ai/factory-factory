import type { ReactNode } from 'react';
import { SectionLabel } from '@/client/components/section-label';
import { StatusDot } from '@/client/components/status-indicators';
import { TabButton, TabList } from '@/client/components/tab-button';
import { cn } from '@/lib/utils';
import { FollowLog } from './follow-log';
import { RightPanelLayout } from './right-panel-layout';
import { isLogsBottomTab, LOG_SOURCES } from './right-panel-logs';
import { TerminalPanel } from './terminal-panel';
import { TerminalTabBar } from './terminal-tab-bar';
import type { RightPanelModel } from './use-right-panel-model';
import type { TerminalTabs } from './use-terminal-tabs';
import type { BottomPanelTab } from './workspace-panel-context';

export interface RightPanelViewProps {
  workspaceId: string;
  model: RightPanelModel;
  /** The workspace tools: changes, files, runs, subagents, inbox, screenshots. */
  topPanel: ReactNode;
  /** The setup log, shown when its source is selected. */
  setupLogsPanel: ReactNode;
  className?: string;
}

/**
 * The right panel from its model: the workspace tools above, and below them
 * the Logs tab (setup, dev and post-run logs) beside the terminal tabs.
 */
export function RightPanelView({
  workspaceId,
  model,
  topPanel,
  setupLogsPanel,
  className,
}: RightPanelViewProps) {
  const {
    isMobile,
    activeBottomTab,
    onBottomTabChange,
    lastLogsTab,
    onOpenLogs,
    logStatuses,
    logsGroupStatus,
    terminal,
    isTerminalVisible,
  } = model;
  const isLogsActive = isLogsBottomTab(activeBottomTab);

  const bottomPanel = (
    <div className="flex flex-col h-full min-h-0">
      {/* Unified tab bar with terminal tabs inline */}
      <div
        className={cn(
          'flex items-center gap-0.5 px-1.5 py-0.5 bg-shell min-w-0 overflow-x-auto',
          isMobile && 'min-h-9 p-1 [&_button]:min-h-9 [&_button]:min-w-9',
          !isLogsActive && 'border-b'
        )}
      >
        <TerminalControls
          activeBottomTab={activeBottomTab}
          terminal={terminal}
          onTabChange={onBottomTabChange}
          leadingTabs={
            !isMobile && (
              <TabButton
                size="sm"
                label="Logs"
                icon={<StatusDot tone={logsGroupStatus} size="xs" />}
                isActive={isLogsActive}
                onSelect={onOpenLogs}
              />
            )
          }
        />
      </div>

      {isLogsActive && (
        <div
          className={cn(
            'flex items-center gap-2 px-1.5 py-0.5 bg-shell border-b min-w-0',
            isMobile && 'px-2 py-1 [&_button]:min-h-9 [&_button]:min-w-9'
          )}
        >
          <SectionLabel className={cn('shrink-0 whitespace-nowrap', !isMobile && 'pl-2')}>
            Log source
          </SectionLabel>
          <TabList
            aria-label="Log source"
            className="gap-0.5 min-w-0 overflow-x-auto scrollbar-hide"
          >
            {LOG_SOURCES.map(({ tab, label }) => (
              <TabButton
                key={tab}
                size="sm"
                label={label}
                icon={<StatusDot tone={logStatuses[tab]} size="xs" />}
                isActive={lastLogsTab === tab}
                onSelect={() => onBottomTabChange(tab)}
              />
            ))}
          </TabList>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-hidden">
        {activeBottomTab === 'setup-logs' && setupLogsPanel}
        {activeBottomTab === 'dev-logs' && (
          <FollowLog
            output={model.devLogsOutput}
            emptyMessage="Waiting for dev server output…"
            className="h-full"
          />
        )}
        {activeBottomTab === 'post-run-logs' && (
          <FollowLog
            output={model.postRunLogsOutput}
            emptyMessage="Waiting for post-run script output…"
            className="h-full"
          />
        )}
        <div hidden={activeBottomTab !== 'terminal'} className="h-full" data-testid="terminal-pane">
          <TerminalPanel
            terminal={terminal}
            isVisible={isTerminalVisible}
            autoCreateWhenEmpty
            className="h-full"
          />
        </div>
      </div>
    </div>
  );

  return (
    <RightPanelLayout
      workspaceId={workspaceId}
      isMobile={isMobile}
      mobilePanel={model.mobilePanel}
      activeTopTab={model.activeTopTab}
      activeBottomTab={activeBottomTab}
      unreadCount={model.unreadCount}
      showRuns={model.hasRuns}
      onOpenLogs={onOpenLogs}
      className={className}
      topPanel={topPanel}
      bottomPanel={bottomPanel}
    />
  );
}

export function TerminalControls({
  activeBottomTab,
  terminal,
  onTabChange,
  leadingTabs,
}: {
  activeBottomTab: BottomPanelTab;
  terminal: Pick<TerminalTabs, 'activeTabId' | 'selectTab' | 'closeTab' | 'newTab'> & {
    tabs: Array<{ id: string; label: string }>;
  };
  onTabChange: (tab: BottomPanelTab) => void;
  /** Panel tabs before the terminals, in the same tablist (the desktop Logs tab). */
  leadingTabs?: ReactNode;
}) {
  const hasTabs = terminal.tabs.length > 0;
  const openTerminal = () => onTabChange('terminal');
  return (
    <TerminalTabBar
      tabs={hasTabs ? terminal.tabs : [{ id: 'empty', label: 'Terminal' }]}
      activeTabId={
        activeBottomTab === 'terminal' ? (hasTabs ? terminal.activeTabId : 'empty') : null
      }
      onSelectTab={(id) => {
        openTerminal();
        if (hasTabs) {
          terminal.selectTab(id);
        }
      }}
      onCloseTab={hasTabs ? terminal.closeTab : undefined}
      onNewTab={() => {
        openTerminal();
        // Opening an empty panel creates its first terminal automatically.
        if (hasTabs) {
          terminal.newTab();
        }
      }}
      leadingTabs={leadingTabs}
      className="min-w-0 flex-1"
    />
  );
}
