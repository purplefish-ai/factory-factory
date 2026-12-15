import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { trpc } from '@/client/data/trpc';
import { projectWorkspaceListQuery } from '@/client/data/workspace-queries';

/** Observer-only settings; cache options and the commit hook stay with workspace-queries. */
export interface ProjectWorkspaceQuerySettings {
  staleTime?: number;
}

/** Board, sidebar, switcher and forms share the existing tRPC query key and writer. */
export function useProjectWorkspaceQuery(
  projectId: string | undefined,
  { staleTime }: ProjectWorkspaceQuerySettings = {}
) {
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();
  const options = projectWorkspaceListQuery(queryClient, utils.client, projectId ?? '');
  return useQuery({
    ...options,
    staleTime: staleTime ?? options.staleTime,
    enabled: Boolean(projectId),
  });
}

/**
 * Several projects' lists, such as the switcher's other projects. Those get no
 * live snapshots, so `staleTime` lets each mount refetch a list it shows.
 */
export function useProjectWorkspaceQueries(
  projectIds: readonly string[],
  { enabled = true, staleTime }: ProjectWorkspaceQuerySettings & { enabled?: boolean } = {}
) {
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();
  return useQueries({
    queries: projectIds.map((projectId) => {
      const options = projectWorkspaceListQuery(queryClient, utils.client, projectId);
      return { ...options, staleTime: staleTime ?? options.staleTime, enabled };
    }),
  });
}
