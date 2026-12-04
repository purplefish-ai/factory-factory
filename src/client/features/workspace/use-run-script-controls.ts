import { useState } from 'react';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { useRunScriptStatus } from './use-run-script-status';
import { useWorkspacePanelActions } from './workspace-panel-context';

/**
 * The dev server's status and its start, stop and setup requests for one
 * workspace. Starting opens the dev logs; saving a configuration closes the
 * setup panel.
 */
export function useRunScriptControls(workspaceId: string) {
  const { setActiveBottomTab, setRightPanelVisible } = useWorkspacePanelActions();
  const [setupPanelOpen, setSetupPanelOpen] = useState(false);
  const utils = trpc.useUtils();
  const { data: status, refetch } = useRunScriptStatus(workspaceId);

  // Failures surface through the app's fallback mutation error toast.
  const startScript = trpc.workspace.startRunScript.useMutation({
    meta: { errorToast: "Couldn't start dev server." },
    onSuccess: () => {
      runInBackground(refetch());
      setActiveBottomTab('dev-logs');
      setRightPanelVisible(true);
    },
  });

  const stopScript = trpc.workspace.stopRunScript.useMutation({
    meta: { errorToast: "Couldn't stop dev server." },
    onSuccess: () => {
      runInBackground(refetch());
    },
  });

  const createConfig = trpc.workspace.createFactoryConfig.useMutation({
    // The setup panel renders the error inline.
    meta: { errorToast: false },
    onSuccess: () => {
      runInBackground(utils.workspace.getRunScriptStatus.invalidate({ workspaceId }));
      setSetupPanelOpen(false);
    },
  });

  // The stream carries the status, not the saved commands, so read them afresh
  // before showing them: another device may have changed them.
  const openSetupPanel = () => {
    setSetupPanelOpen(true);
    runInBackground(refetch({ throwOnError: true }));
  };

  return {
    status,
    /** Starts an idle script or stops a running one. */
    toggle: () => {
      if (status?.status === 'RUNNING') {
        stopScript.mutate({ workspaceId });
      } else {
        startScript.mutate({ workspaceId });
      }
    },
    starting: startScript.isPending,
    stopping: stopScript.isPending,
    openSetupPanel,
    setupPanel: {
      open: setupPanelOpen,
      onOpenChange: setSetupPanelOpen,
      onSave: (config: Parameters<typeof createConfig.mutate>[0]['config']) => {
        createConfig.mutate({ workspaceId, config });
      },
      isPending: createConfig.isPending,
      error: createConfig.error,
    },
  };
}
