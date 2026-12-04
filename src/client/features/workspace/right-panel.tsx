import { memo, useCallback } from 'react';
import type { SubagentSelection } from '@/client/features/subagents';
import { TopPanelArea } from './right-panel-tools';
import { RightPanelView } from './right-panel-view';
import { SetupLogsPanel } from './setup-logs-panel';
import { useRightPanelModel } from './use-right-panel-model';

interface RightPanelProps {
  workspaceId: string;
  className?: string;
  isTakingScreenshots?: boolean;
  onTakeScreenshots?: () => Promise<void>;
  selectedSessionId?: string | null;
  selectedSessionName?: string | null;
  selectedSessionReady?: boolean;
  selectedSessionControlId?: string;
  selectedSessionControlRuntimeId?: string;
  onOpenSubagent?: (selection: SubagentSelection) => void;
}

/**
 * The workspace's right panel: `useRightPanelModel` state rendered by
 * `RightPanelView`, with the workspace tools and setup log as its panes.
 */
export const RightPanel = memo(function RightPanel({
  workspaceId,
  className,
  isTakingScreenshots = false,
  onTakeScreenshots,
  selectedSessionId = null,
  selectedSessionName = null,
  selectedSessionReady = false,
  selectedSessionControlId,
  selectedSessionControlRuntimeId,
  onOpenSubagent = () => undefined,
}: RightPanelProps) {
  const model = useRightPanelModel(workspaceId);
  const { onTopTabChange } = model;

  const handleTakeScreenshots = useCallback(() => {
    onTopTabChange('screenshots');
    void onTakeScreenshots?.();
  }, [onTopTabChange, onTakeScreenshots]);

  return (
    <RightPanelView
      workspaceId={workspaceId}
      model={model}
      className={className}
      topPanel={
        <TopPanelArea
          compact={model.isMobile}
          unreadCount={model.unreadCount}
          projectId={model.projectId}
          workspaceId={workspaceId}
          activeTopTab={model.activeTopTab}
          onTopTabChange={onTopTabChange}
          isTakingScreenshots={isTakingScreenshots}
          onTakeScreenshots={onTakeScreenshots ? handleTakeScreenshots : undefined}
          periodicTaskId={model.periodicTaskId}
          hasEventOrigin={model.hasEventOrigin}
          isParentWorkspace={model.isParentWorkspace}
          selectedSessionId={selectedSessionId}
          selectedSessionName={selectedSessionName}
          selectedSessionReady={selectedSessionReady}
          selectedSessionControlId={selectedSessionControlId}
          selectedSessionControlRuntimeId={selectedSessionControlRuntimeId}
          onOpenSubagent={onOpenSubagent}
        />
      }
      setupLogsPanel={<SetupLogsPanel workspaceId={workspaceId} className="h-full" />}
    />
  );
});
