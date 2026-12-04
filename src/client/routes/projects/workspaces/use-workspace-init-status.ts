import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import {
  forgetSetupWarningDismissed,
  isSetupWarningDismissed,
  rememberSetupWarningDismissed,
} from './setup-warning-storage';
import type { useWorkspaceData } from './use-workspace-detail';
import {
  didWorkspaceBecomeAvailable,
  getInitStatusRefetchInterval,
  getSetupWarningDismissed,
  isSetupScriptFailed,
  type ObservedInitStatus,
  withCheckedRetryAvailability,
} from './workspace-init-status';

export function useWorkspaceInitStatus(
  workspaceId: string,
  workspace: ReturnType<typeof useWorkspaceData>['workspace']
) {
  const utils = trpc.useUtils();
  const {
    data: initStatus,
    isPending: isInitStatusPending,
    isError: initStatusError,
  } = trpc.workspace.getInitStatus.useQuery(
    { id: workspaceId },
    { refetchInterval: (query) => getInitStatusRefetchInterval(query.state) }
  );

  const workspaceInitStatus = useMemo(
    () => withCheckedRetryAvailability(initStatus, initStatusError),
    [initStatus, initStatusError]
  );

  // The last init status seen for this workspace; none until its first status loads.
  const previousInitRef = useRef<ObservedInitStatus | undefined>(undefined);
  const hasWorktreePath = workspaceInitStatus?.hasWorktreePath ?? false;
  const detailHasWorktreePath = Boolean(workspace?.worktreePath);

  useEffect(() => {
    const currentStatus = workspaceInitStatus?.status;
    if (currentStatus === undefined) {
      return;
    }
    const current = { workspaceId, status: currentStatus, hasWorktreePath };
    const previous = previousInitRef.current;
    previousInitRef.current = current;
    if (didWorkspaceBecomeAvailable(previous, current, detailHasWorktreePath)) {
      runInBackground(utils.workspace.get.invalidate({ id: workspaceId }));
    }
  }, [workspaceInitStatus?.status, hasWorktreePath, workspaceId, utils, detailHasWorktreePath]);

  const status = workspaceInitStatus?.status;
  const initErrorMessage = workspaceInitStatus?.initErrorMessage ?? null;
  const isScriptFailed = isSetupScriptFailed(status, hasWorktreePath, initErrorMessage);

  // Dismissal is remembered per workspace and error, so navigating away and back
  // does not resurface it. It is read while rendering for the current workspace,
  // so another workspace's answer never shows for a commit.
  const [dismissed, setDismissed] = useState<{
    workspaceId: string;
    message: string | null;
  } | null>(null);
  const hasStatus = workspaceInitStatus !== undefined;
  const dismissible = workspaceInitStatus?.chatBanner?.showDismiss === true;
  const dismissedThisVisit =
    dismissed?.workspaceId === workspaceId && dismissed.message === initErrorMessage;
  const setupWarningDismissed = useMemo(
    () =>
      getSetupWarningDismissed({
        hasStatus,
        initErrorMessage,
        dismissible,
        dismissedThisVisit,
        isRemembered: () => isSetupWarningDismissed(workspaceId, initErrorMessage),
      }),
    [hasStatus, initErrorMessage, dismissible, dismissedThisVisit, workspaceId]
  );

  // A resolved error forgets its dismissal, so the same error shows again if it returns.
  const errorResolved = hasStatus && !initErrorMessage;
  if (errorResolved && dismissed !== null) {
    setDismissed(null);
  }
  useEffect(() => {
    if (errorResolved) {
      forgetSetupWarningDismissed(workspaceId);
    }
  }, [errorResolved, workspaceId]);

  const dismissSetupWarning = useCallback(() => {
    rememberSetupWarningDismissed(workspaceId, initErrorMessage);
    setDismissed({ workspaceId, message: initErrorMessage });
  }, [workspaceId, initErrorMessage]);

  return {
    workspaceInitStatus,
    isInitStatusPending,
    isScriptFailed,
    setupWarningDismissed,
    dismissSetupWarning,
  };
}
