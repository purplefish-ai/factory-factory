import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@/client/lib/trpc';
import {
  type CreatedWorkspace,
  removeWorkspaceFromProjectWorkspaceCache,
} from '@/client/lib/workspace-cache-helpers';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';

/**
 * Pure transitions of one project's workspace list while a creation request is
 * in flight. `useCreateWorkspace` applies them through `setProjectWorkspaceList`;
 * they never restore an earlier list, because snapshot deltas and other
 * mutations land in the same cache while the request runs, and this cache backs
 * the sidebar as well as the board.
 */

export type CreateWorkspaceInput = inferRouterInputs<AppRouter>['workspace']['create'];
export type ProjectWorkspaceList = inferRouterOutputs<AppRouter>['workspace']['listForProject'];
type WorkspaceRow = ProjectWorkspaceList['workspaces'][number];

/** Puts `row` at the head of the list, dropping any row with one of `replacedIds`. */
function withRowFirst(
  list: ProjectWorkspaceList | undefined,
  row: WorkspaceRow,
  replacedIds: string[]
): ProjectWorkspaceList {
  const rest = (list?.workspaces ?? []).filter((workspace) => !replacedIds.includes(workspace.id));
  return { workspaces: [row, ...rest], reviewCount: list?.reviewCount ?? 0 };
}

/** The row shown for a request before the server answers. */
export function optimisticWorkspaceRow(id: string, input: CreateWorkspaceInput): WorkspaceRow {
  return createOptimisticWorkspaceSummary({
    id,
    projectId: input.projectId,
    name: input.type === 'MANUAL' ? input.name : 'New workspace',
    ratchetEnabled: input.type === 'MANUAL' ? (input.ratchetEnabled ?? true) : true,
  });
}

/** Shows a launch at the head of the list before the server answers. */
export function applyOptimisticCreate(
  list: ProjectWorkspaceList | undefined,
  row: WorkspaceRow
): ProjectWorkspaceList {
  return withRowFirst(list, row, [row.id]);
}

/**
 * Replaces the optimistic row with the created workspace at the head of the
 * list. A row a snapshot already delivered for that workspace is newer than the
 * create response, so it is kept as it is.
 */
export function reconcileCreated(
  list: ProjectWorkspaceList | undefined,
  workspace: Pick<CreatedWorkspace, 'id' | 'projectId' | 'name' | 'ratchetEnabled' | 'createdAt'>,
  optimisticWorkspaceId: string
): ProjectWorkspaceList {
  const row =
    list?.workspaces.find((existing) => existing.id === workspace.id) ??
    createOptimisticWorkspaceSummary({
      id: workspace.id,
      projectId: workspace.projectId,
      name: workspace.name,
      ratchetEnabled: workspace.ratchetEnabled,
      createdAt: workspace.createdAt,
    });
  return withRowFirst(list, row, [workspace.id, optimisticWorkspaceId]);
}

/** Drops only the optimistic row after a failed request. */
export function dropOptimistic(
  list: ProjectWorkspaceList | undefined,
  optimisticWorkspaceId: string
): ProjectWorkspaceList | undefined {
  return removeWorkspaceFromProjectWorkspaceCache(list, optimisticWorkspaceId);
}

/**
 * Drops the optimistic row once the list holds the created workspace, which
 * can come from a snapshot before the create response does. That is the first
 * row with the optimistic row's name that was not listed when the request was
 * sent; `reconcileCreated` still runs when the response arrives. Undefined, so
 * nothing is written, while there is nothing to drop.
 */
export function dropDeliveredOptimistic(
  list: ProjectWorkspaceList | undefined,
  optimistic: Pick<WorkspaceRow, 'id' | 'name'>,
  listedIds: ReadonlySet<string>
): ProjectWorkspaceList | undefined {
  if (!list?.workspaces.some((workspace) => workspace.id === optimistic.id)) {
    return undefined;
  }
  const delivered = list.workspaces.some(
    (workspace) =>
      workspace.id !== optimistic.id &&
      !listedIds.has(workspace.id) &&
      workspace.name === optimistic.name
  );
  return delivered ? dropOptimistic(list, optimistic.id) : undefined;
}
