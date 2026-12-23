import { TRPCError } from '@trpc/server';
import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import {
  cosArchiveWorkspacesInputSchema,
  cosArchiveWorkspacesResultSchema,
  type FleetWorkspace,
  listFleetWorkspacesInputSchema,
  listFleetWorkspacesResultSchema,
} from '@/shared/chief-of-staff-tools';
import { ProjectKind, WorkspaceStatus } from '@/shared/core/enums';
import { type Context, router, trustedLocalProcedure } from './trpc';

const UNAVAILABLE = 'Chief of Staff tools require an active Chief of Staff runtime.';
/** Archives at once; each one stops sessions and removes a worktree. */
const ARCHIVE_CONCURRENCY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The caller is the runtime the grant was minted for; no input names it. */
function authorize(ctx: Context) {
  const runtime = ctx.appContext.services.chiefOfStaffMcpGrants?.authorize(
    ctx.workspaceMcpAuthorization
  );
  if (!runtime) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: UNAVAILABLE });
  }
  return runtime;
}

function requireCurrent(isCurrent: () => boolean): void {
  if (!isCurrent()) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: UNAVAILABLE });
  }
}

/**
 * A keyset cursor: the sort key of the last row returned. Activity between
 * pages moves a workspace to the end, which would make an offset skip rows.
 */
type CursorKey = { lastSeen: number; workspaceId: string };

function encodeCursor(key: CursorKey): string {
  return `${key.lastSeen}:${key.workspaceId}`;
}

function parseCursor(cursor: string | undefined): CursorKey | null {
  if (cursor === undefined) {
    return null;
  }
  const separator = cursor.indexOf(':');
  const lastSeen = Number(cursor.slice(0, separator));
  const workspaceId = cursor.slice(separator + 1);
  if (separator <= 0 || !Number.isSafeInteger(lastSeen) || workspaceId.length === 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid cursor.' });
  }
  return { lastSeen, workspaceId };
}

function compareKeys(a: CursorKey, b: CursorKey): number {
  return a.lastSeen - b.lastSeen || a.workspaceId.localeCompare(b.workspaceId);
}

export const chiefOfStaffRouter = router({
  listWorkspaces: trustedLocalProcedure
    .input(listFleetWorkspacesInputSchema)
    .output(listFleetWorkspacesResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const after = parseCursor(input.cursor);
      const { projectManagementService, workspaceQueryService } = ctx.appContext.services;
      const projects = (await projectManagementService.list({ isArchived: false })).filter(
        (project) =>
          project.kind !== ProjectKind.CHIEF_OF_STAFF &&
          (input.projectId === undefined || project.id === input.projectId)
      );

      const rows: FleetWorkspace[] = [];
      for (const project of projects) {
        for (const row of await workspaceQueryService.fleetForProject(project.id)) {
          const { workspace, derivedState, pendingRequestType, gitStats } = row;
          rows.push({
            workspaceId: workspace.id,
            name: workspace.name,
            projectId: project.id,
            projectName: project.name,
            status: workspace.status,
            boardColumn: derivedState.kanbanColumn,
            isWorking: derivedState.isWorking,
            needsUser: pendingRequestType !== null,
            parentWorkspaceId: workspace.parentWorkspaceId,
            createdAt: workspace.createdAt.toISOString(),
            lastActivityAt: row.lastActivityAt,
            pullRequests: workspace.prs.map((pr) => ({ url: pr.url, state: pr.state })),
            gitStats: gitStats
              ? {
                  additions: gitStats.additions,
                  deletions: gitStats.deletions,
                  hasUncommitted: gitStats.hasUncommitted,
                }
              : null,
          });
        }
      }
      requireCurrent(isCurrent);

      const now = Date.now();
      const keyOf = (row: FleetWorkspace): CursorKey => ({
        lastSeen: Date.parse(row.lastActivityAt ?? row.createdAt),
        workspaceId: row.workspaceId,
      });
      const matching = rows
        .filter(
          (row) =>
            input.idleForDays === undefined ||
            now - keyOf(row).lastSeen >= input.idleForDays * DAY_MS
        )
        .filter((row) => after === null || compareKeys(keyOf(row), after) > 0)
        // Least recently active first: the order cleanup reads in.
        .sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
      const items = matching.slice(0, input.limit);
      const last = items.at(-1);
      return {
        items,
        nextCursor: last && matching.length > items.length ? encodeCursor(keyOf(last)) : null,
      };
    }),
  /**
   * Archives workspaces in any project, with no click: the Chief of Staff is
   * trusted to clean up. It never archives the Chief of Staff project's own
   * workspaces, so it cannot end its own conversation.
   */
  archiveWorkspaces: trustedLocalProcedure
    .input(cosArchiveWorkspacesInputSchema)
    .output(cosArchiveWorkspacesResultSchema)
    .mutation(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const { archiveWorkspace, workspaceDataService, createLogger } = ctx.appContext.services;
      const logger = createLogger('chief-of-staff-trpc');
      const ids = [...new Set(input.workspaceIds)];
      const limit = createConcurrencyLimit(ARCHIVE_CONCURRENCY);
      const results = await Promise.all(
        ids.map((workspaceId) =>
          limit(async () => {
            // The grant is checked again before each archive, so a stopped runtime archives nothing more.
            requireCurrent(isCurrent);
            try {
              const workspace = await workspaceDataService.findByIdWithProject(workspaceId);
              if (!workspace) {
                return { workspaceId, archived: false, error: 'Workspace not found.' };
              }
              if (workspace.project.kind === ProjectKind.CHIEF_OF_STAFF) {
                return {
                  workspaceId,
                  archived: false,
                  error: 'Chief of Staff workspaces cannot be archived with this tool.',
                };
              }
              // The lookup awaited: a runtime stopped meanwhile archives nothing more.
              requireCurrent(isCurrent);
              const archived = await archiveWorkspace(workspace, {}, ctx.appContext.services);
              if (archived.status !== WorkspaceStatus.ARCHIVED) {
                return {
                  workspaceId,
                  archived: false,
                  error: 'Archive is still in progress; check again later.',
                };
              }
              logger.info('Chief of Staff archived a workspace', {
                workspaceId,
                projectId: workspace.projectId,
              });
              return { workspaceId, archived: true };
            } catch (error) {
              if (error instanceof TRPCError) {
                throw error;
              }
              return {
                workspaceId,
                archived: false,
                error: error instanceof Error ? error.message : 'Archive failed.',
              };
            }
          })
        )
      );
      return { results };
    }),
});
