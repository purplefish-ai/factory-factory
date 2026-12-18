import { TRPCError } from '@trpc/server';
import {
  type FleetWorkspace,
  listFleetWorkspacesInputSchema,
  listFleetWorkspacesResultSchema,
} from '@/shared/chief-of-staff-tools';
import { ProjectKind } from '@/shared/core/enums';
import { type Context, router, trustedLocalProcedure } from './trpc';

const UNAVAILABLE = 'Chief of Staff tools require an active Chief of Staff runtime.';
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

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) {
    return 0;
  }
  const offset = Number(cursor);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid cursor.' });
  }
  return offset;
}

export const chiefOfStaffRouter = router({
  listWorkspaces: trustedLocalProcedure
    .input(listFleetWorkspacesInputSchema)
    .output(listFleetWorkspacesResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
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
      const lastSeen = (row: FleetWorkspace) => Date.parse(row.lastActivityAt ?? row.createdAt);
      const matching = rows
        .filter(
          (row) =>
            input.idleForDays === undefined || now - lastSeen(row) >= input.idleForDays * DAY_MS
        )
        // Least recently active first: the order cleanup reads in.
        .sort((a, b) => lastSeen(a) - lastSeen(b) || a.workspaceId.localeCompare(b.workspaceId));
      const offset = parseCursor(input.cursor);
      const items = matching.slice(offset, offset + input.limit);
      const next = offset + items.length;
      return { items, nextCursor: next < matching.length ? String(next) : null };
    }),
});
