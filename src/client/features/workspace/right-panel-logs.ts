import type { StatusTone } from '@/client/lib/status-tones';
import type { BottomPanelTab } from './workspace-panel-context';

/** A bottom-panel tab that shows a log rather than a terminal. */
export type LogsBottomTab = Exclude<BottomPanelTab, 'terminal'>;

export function isLogsBottomTab(tab: BottomPanelTab): tab is LogsBottomTab {
  return tab === 'setup-logs' || tab === 'dev-logs' || tab === 'post-run-logs';
}

/** The log sources in the order the Logs tab lists them. */
export const LOG_SOURCES: readonly { tab: LogsBottomTab; label: string }[] = [
  { tab: 'setup-logs', label: 'Setup' },
  { tab: 'dev-logs', label: 'Dev' },
  { tab: 'post-run-logs', label: 'Post-Run' },
];

/** A log source's status dot: running (pulsing), connected or failed. */
export type LogStatus = Extract<StatusTone, 'success' | 'working' | 'danger'>;

/** The setup log's dot from the workspace's init status. */
export function getSetupLogsStatus(status: string | undefined): LogStatus {
  if (status === 'READY' || status === 'ARCHIVING' || status === 'ARCHIVED') {
    return 'success';
  }
  if (status === 'FAILED') {
    return 'danger';
  }
  return 'working';
}

/** A streamed log's dot from its socket: connected, dropped, or still connecting. */
export function getStreamingLogsStatus({
  connected,
  hasDisconnected,
}: {
  connected: boolean;
  hasDisconnected: boolean;
}): LogStatus {
  if (connected) {
    return 'success';
  }
  if (hasDisconnected) {
    return 'danger';
  }
  return 'working';
}

/**
 * The Logs tab's dot. Setup decides while it is running or failed; after it
 * succeeds, a failed stream wins over a connecting one.
 */
export function getLogsGroupStatus({
  setupLogsStatus,
  devLogsStatus,
  postRunLogsStatus,
}: {
  setupLogsStatus: LogStatus;
  devLogsStatus: LogStatus;
  postRunLogsStatus: LogStatus;
}): LogStatus {
  if (setupLogsStatus === 'danger') {
    return 'danger';
  }
  if (setupLogsStatus === 'working') {
    return 'working';
  }
  if (devLogsStatus === 'danger' || postRunLogsStatus === 'danger') {
    return 'danger';
  }
  if (devLogsStatus === 'working' || postRunLogsStatus === 'working') {
    return 'working';
  }
  return 'success';
}
