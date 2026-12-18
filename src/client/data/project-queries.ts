import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { type AppRouter, trpc } from '@/client/data/trpc';
import { pinChiefOfStaffFirst } from '@/client/lib/project-kind';

/**
 * The only module that reads `project.list` and `project.getBySlug` or writes
 * their caches; `factory/query-owner` keeps other files on these helpers.
 * Invalidation goes through `invalidateProject` and `invalidateProjectLists`
 * (`./project-cache.ts`).
 *
 * - A slug read never runs for an empty slug.
 * - A cache patch reaches every cached list variant (active, archived, with
 *   board counts), because only this module knows they share a project's rows.
 */

type ProjectListInput = inferRouterInputs<AppRouter>['project']['list'];
type ProjectListItem = inferRouterOutputs<AppRouter>['project']['list'][number];
type TrpcUtils = ReturnType<typeof trpc.useUtils>;

/** The Chief of Staff project comes first; the rest keep the server's order. */
interface ProjectListQueryOptions {
  enabled?: boolean;
  refetchInterval?: number | false;
}

/** Projects matching `input`; omit it for every project, archived or not. */
export function useProjectList(input?: ProjectListInput, options?: ProjectListQueryOptions) {
  return trpc.project.list.useQuery(input, { ...options, select: pinChiefOfStaffFirst });
}

/** Non-archived projects; `undefined` until the list loads, and after a failed load. */
export function useProjects() {
  const { data: projects } = useProjectList({ isArchived: false });
  return { projects };
}

/** The project a route names; idle while the slug is empty. */
export function useProjectBySlug(slug: string | null | undefined) {
  return trpc.project.getBySlug.useQuery({ slug: slug ?? '' }, { enabled: !!slug });
}

/** Applies a saved change to one project in every cached project list. */
export function patchCachedProject(
  utils: TrpcUtils,
  projectId: string,
  patch: Partial<ProjectListItem>
): void {
  utils.project.list.setQueriesData(undefined, {}, (projects) =>
    projects?.map((project) => (project.id === projectId ? { ...project, ...patch } : project))
  );
}
