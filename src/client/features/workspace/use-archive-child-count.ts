import { trpc } from '@/client/lib/trpc';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/** What an archive confirmation knows about the workspace's active children. */
export interface ArchiveChildCount {
  activeChildCount: number;
  /** `ready` once the count is known, or when there is nothing to count. */
  childCountStatus: 'loading' | 'error' | 'ready';
  retryChildCount: () => void;
}

/**
 * How many children a parent workspace still has, for its archive
 * confirmation; the only `workspace.listChildren` read for archiving. Fetched
 * only while `confirming`; a child workspace has none. `creationSource` is
 * `undefined` while the workspace has not loaded, which counts as a parent.
 * Pass the result to `ArchiveWorkspaceDialog` as `childCount`.
 */
export function useArchiveChildCount(
  workspace: { id: string; creationSource: WorkspaceSummary<Date>['creationSource'] | undefined },
  confirming: boolean
): ArchiveChildCount {
  const enabled = confirming && workspace.creationSource !== 'CHILD_WORKSPACE';
  const query = trpc.workspace.listChildren.useQuery(
    { parentWorkspaceId: workspace.id },
    { enabled }
  );
  const childCountStatus = (() => {
    if (!enabled || query.data) {
      return 'ready';
    }
    // A retry shows as loading again until it settles.
    return query.isError && !query.isFetching ? 'error' : 'loading';
  })();
  return {
    activeChildCount: query.data?.length ?? 0,
    childCountStatus,
    retryChildCount: () => void query.refetch(),
  };
}
