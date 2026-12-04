import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/**
 * The only reader of `workspace.listChildren`; `factory/query-owner` keeps
 * other files on these hooks. Children may live in other projects, which the
 * project snapshot stream does not carry, so views that show the family poll
 * the list and archive confirmations read it while they are open.
 */

/** A parent's child workspaces, polled while a family view is open. */
export function useChildWorkspaces(parentWorkspaceId: string) {
  return trpc.workspace.listChildren.useQuery(
    { parentWorkspaceId },
    { refetchInterval: POLL_INTERVAL_MS.workspaceContext }
  );
}

/** What an archive confirmation knows about the workspace's active children. */
export interface ArchiveChildCount {
  activeChildCount: number;
  /** `ready` once the count is known, or when there is nothing to count. */
  childCountStatus: 'loading' | 'error' | 'ready';
  retryChildCount: () => void;
}

/**
 * How many children a parent workspace still has, for its archive
 * confirmation on the board and in the workspace. Fetched only while
 * `confirming`; a child workspace has none. `creationSource` is `undefined`
 * while the workspace has not loaded, which counts as a parent. A count is
 * `ready` only once known, so a loading or failed read never shows as zero.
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
