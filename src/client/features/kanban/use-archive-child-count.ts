import { trpc } from '@/client/lib/trpc';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

export interface ArchiveChildCount {
  activeChildCount: number;
  /** `ready` once the count is known, or when there is nothing to count. */
  childCountStatus: 'loading' | 'error' | 'ready';
  retryChildCount: () => void;
}

/**
 * How many children a parent workspace still has, for its archive
 * confirmation. Fetched only while `confirming`; a child workspace has none.
 */
export function useArchiveChildCount(
  workspace: Pick<WorkspaceSummary<Date>, 'id' | 'creationSource'>,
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
