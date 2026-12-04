import type { trpc } from '@/client/data/trpc';

type TrpcUtils = ReturnType<typeof trpc.useUtils>;

/**
 * Invalidates every cached project list (active, archived, with board counts)
 * after projects are added. Active queries refetch; inactive ones refetch when
 * next used.
 */
export function invalidateProjectLists(utils: TrpcUtils): Promise<unknown> {
  return utils.project.list.invalidate();
}

/**
 * Invalidates every cached read of one project after it changes: the list,
 * by id and by slug. Active queries refetch; inactive ones refetch when next used.
 */
export function invalidateProject(utils: TrpcUtils, projectId: string): Promise<unknown> {
  return Promise.all([
    invalidateProjectLists(utils),
    utils.project.getById.invalidate({ id: projectId }),
    // Slug reads are keyed by slug, which callers that only know the id cannot name.
    utils.project.getBySlug.invalidate(),
  ]);
}
