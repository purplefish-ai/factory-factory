import { TRPCError } from '@trpc/server';
import {
  cosListAutomationSourcesInputSchema,
  cosListAutomationSourcesResultSchema,
  cosProposeAutomationInputSchema,
  cosProposeAutomationResultSchema,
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
  listAutomationSources: trustedLocalProcedure
    .input(cosListAutomationSourcesInputSchema)
    .output(cosListAutomationSourcesResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const result = await ctx.appContext.services.agentAuthoring.sourcesForProject(input);
      requireCurrent(isCurrent);
      return result;
    }),
  proposeAutomation: trustedLocalProcedure
    .input(cosProposeAutomationInputSchema)
    .output(cosProposeAutomationResultSchema)
    .mutation(async ({ ctx, input }) => {
      const { workspaceId, isCurrent } = authorize(ctx);
      requireCurrent(isCurrent);
      // The proposal lives in the Chief of Staff conversation; only its target is another project.
      const proposal = await ctx.appContext.services.agentAuthoring.proposeForProject({
        ...input,
        workspaceId,
      });
      requireCurrent(isCurrent);
      return { ...proposal, type: 'automation_proposal' as const, proposalId: proposal.id };
    }),
});
