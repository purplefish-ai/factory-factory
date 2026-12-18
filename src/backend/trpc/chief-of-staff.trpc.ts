import { TRPCError } from '@trpc/server';
import { ActivityWindowError, parseBound, resolveWindow } from '@/shared/activity-time';
import {
  activityMaxWindowDays,
  activitySummaryInputSchema,
  activitySummaryResultSchema,
  type FleetWorkspace,
  findPatternsInputSchema,
  findPatternsResultSchema,
  listFleetWorkspacesInputSchema,
  listFleetWorkspacesResultSchema,
  readWorkspaceActivityInputSchema,
  readWorkspaceActivityResultSchema,
  searchActivityInputSchema,
  searchActivityResultSchema,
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

/** Live workspaces of every project but the Chief of Staff's own, from cached data only. */
async function liveWorkspaces(ctx: Context, projectId?: string, withFleet = true) {
  const { projectManagementService, workspaceQueryService } = ctx.appContext.services;
  const allProjects = await projectManagementService.list({ isArchived: false });
  const projectNames = new Map(allProjects.map((project) => [project.id, project.name]));
  const projects = allProjects.filter(
    (project) =>
      project.kind !== ProjectKind.CHIEF_OF_STAFF &&
      (projectId === undefined || project.id === projectId)
  );
  const live = [];
  for (const project of withFleet ? projects : []) {
    for (const { workspace } of await workspaceQueryService.fleetForProject(project.id)) {
      live.push({
        workspaceId: workspace.id,
        name: workspace.name,
        projectId: project.id,
        createdAt: workspace.createdAt.getTime(),
        doneAt: workspace.doneAt ? workspace.doneAt.getTime() : null,
        prs: workspace.prs.map((pr) => ({ state: pr.state })),
      });
    }
  }
  const exclude = allProjects
    .filter((project) => project.kind === ProjectKind.CHIEF_OF_STAFF)
    .map((project) => project.id);
  return { live, projectNames, exclude };
}

function parseBoundOrBadRequest(value: string, timeZone: string): number {
  const ms = parseBound(value, timeZone);
  if (Number.isNaN(ms)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid since or until.' });
  }
  return ms;
}

function windowOrBadRequest(since: string, until: string, timeZone: string) {
  try {
    return resolveWindow(since, until, timeZone, activityMaxWindowDays);
  } catch (error) {
    if (error instanceof ActivityWindowError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
    }
    throw error;
  }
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
  activitySummary: trustedLocalProcedure
    .input(activitySummaryInputSchema)
    .output(activitySummaryResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const { activityLedger, userSettingsQueryService } = ctx.appContext.services;
      const activityReports = activityLedger.reports;
      const timeZone = await userSettingsQueryService.getTimeZone();
      const window = windowOrBadRequest(input.since, input.until, timeZone);
      const { live, projectNames, exclude } = await liveWorkspaces(ctx, input.projectId);
      const result = await activityReports.summary({
        exclude,
        window,
        timeZone,
        projectId: input.projectId,
        live,
        projectNames,
      });
      requireCurrent(isCurrent);
      return result;
    }),

  searchActivity: trustedLocalProcedure
    .input(searchActivityInputSchema)
    .output(searchActivityResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const { activityLedger, userSettingsQueryService } = ctx.appContext.services;
      const activityReports = activityLedger.reports;
      const timeZone = await userSettingsQueryService.getTimeZone();
      const given =
        input.since === undefined ? null : parseBoundOrBadRequest(input.since, timeZone);
      const end = input.until === undefined ? null : parseBoundOrBadRequest(input.until, timeZone);
      // Without a start, search only the last 92 days (before `until` when given): the scan is a
      // substring match over prompt text, so it must stay bounded.
      const start = given ?? (end ?? Date.now()) - activityMaxWindowDays * DAY_MS;
      if (input.since !== undefined && input.until !== undefined) {
        windowOrBadRequest(input.since, input.until, timeZone);
      }
      const { live, projectNames, exclude } = await liveWorkspaces(ctx, input.projectId);
      let found;
      try {
        found = await activityReports.search({
          query: input.query,
          window: { start, end },
          projectId: input.projectId,
          exclude,
          cursor: input.cursor,
          limit: input.limit,
          live,
          timeZone,
        });
      } catch (error) {
        if (error instanceof ActivityWindowError) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
        }
        throw error;
      }
      requireCurrent(isCurrent);
      return {
        items: found.page.map((item) => ({
          ...item,
          projectName: projectNames.get(item.projectId) ?? null,
        })),
        nextCursor: found.nextCursor,
        searchedSince: new Date(start).toISOString(),
        note:
          given === null
            ? `No since was given, so only the ${activityMaxWindowDays} days before ${
                end === null ? 'now' : 'until'
              } were searched. Matching is case-insensitive for ASCII letters only.`
            : 'Matching is case-insensitive for ASCII letters only.',
      };
    }),

  findPatterns: trustedLocalProcedure
    .input(findPatternsInputSchema)
    .output(findPatternsResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const { activityLedger, userSettingsQueryService } = ctx.appContext.services;
      const activityReports = activityLedger.reports;
      const timeZone = await userSettingsQueryService.getTimeZone();
      const window = windowOrBadRequest(input.since, input.until, timeZone);
      const { exclude } = await liveWorkspaces(ctx, undefined, false);
      const result = await activityReports.patterns({
        exclude,
        window,
        minOccurrences: input.minOccurrences,
        limit: input.limit,
      });
      requireCurrent(isCurrent);
      return {
        timeZone,
        window: {
          since: new Date(window.start).toISOString(),
          until: new Date(window.end).toISOString(),
        },
        ...result,
        patterns: result.patterns.map((pattern) => ({
          ...pattern,
          examples: pattern.examples.map((example) => ({
            ...example,
            at: new Date(example.at).toISOString(),
          })),
        })),
      };
    }),

  readWorkspaceActivity: trustedLocalProcedure
    .input(readWorkspaceActivityInputSchema)
    .output(readWorkspaceActivityResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      let result;
      try {
        const { exclude } = await liveWorkspaces(ctx, undefined, false);
        result = await ctx.appContext.services.activityLedger.reports.readWorkspace({
          ...input,
          exclude,
        });
      } catch (error) {
        if (error instanceof ActivityWindowError) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
        }
        throw error;
      }
      requireCurrent(isCurrent);
      return result;
    }),
});
