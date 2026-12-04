import { useEffect, useRef } from 'react';
import { trpc } from '@/client/data/trpc';
import type { useWorkspaceData } from './use-workspace-detail';

type WorkspaceHasChangesSource = Pick<
  NonNullable<ReturnType<typeof useWorkspaceData>['workspace']>,
  'hasHadSessions' | 'prState'
>;

/** Whether a workspace without a pull request has changes; rechecked when its sessions stop working. */
export function useWorkspaceHasChanges(
  workspaceId: string,
  workspace: WorkspaceHasChangesSource | undefined,
  running: boolean
): boolean | undefined {
  const utils = trpc.useUtils();
  const shouldCheckForChanges = workspace?.hasHadSessions === true && workspace.prState === 'NONE';
  const { data: hasChanges } = trpc.workspace.hasChanges.useQuery(
    { workspaceId },
    { enabled: shouldCheckForChanges }
  );
  const previousStateRef = useRef({ workspaceId, running });

  useEffect(() => {
    const previousState = previousStateRef.current;
    if (
      shouldCheckForChanges &&
      previousState.workspaceId === workspaceId &&
      previousState.running &&
      !running
    ) {
      void utils.workspace.hasChanges.invalidate({ workspaceId });
    }
    previousStateRef.current = { workspaceId, running };
  }, [running, shouldCheckForChanges, utils, workspaceId]);

  return hasChanges;
}
