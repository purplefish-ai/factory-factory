import { trpc } from '@/client/lib/trpc';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/**
 * How many children a parent workspace still has, for its archive
 * confirmation. Fetched only while `confirming`; a child workspace has none.
 */
export function useArchiveChildCount(
  workspace: Pick<WorkspaceSummary<Date>, 'id' | 'creationSource'>,
  confirming: boolean
): number {
  const isParent = workspace.creationSource !== 'CHILD_WORKSPACE';
  const { data: children } = trpc.workspace.listChildren.useQuery(
    { parentWorkspaceId: workspace.id },
    { enabled: confirming && isParent }
  );
  return children?.length ?? 0;
}
