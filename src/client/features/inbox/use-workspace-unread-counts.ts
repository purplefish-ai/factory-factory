import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import type { WorkspaceUnreadMailCounts } from '@/shared/workspace-mail';

/** One shared project query, not one mail-list request per workspace row. */
export function useWorkspaceUnreadCounts(projectId: string | undefined): {
  data: WorkspaceUnreadMailCounts | undefined;
} {
  const query = trpc.workspace.unreadMailCounts.useQuery(
    { projectId: projectId ?? '' },
    {
      enabled: Boolean(projectId),
      refetchInterval: POLL_INTERVAL_MS.workspaceContext,
    }
  );
  return { data: query.data };
}
