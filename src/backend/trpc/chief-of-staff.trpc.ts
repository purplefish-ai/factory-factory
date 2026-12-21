import { TRPCError } from '@trpc/server';
import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import {
  type ArchiveRuleDeps,
  type ArchiveRuleFacts,
  evaluateArchiveCandidate,
} from '@/backend/orchestration/chief-of-staff/archive-candidates.orchestrator';
import {
  type ArchiveCandidate,
  archiveProposalReferenceSchema,
  archiveProposalSchema,
  type ConfirmArchiveResult,
  confirmArchiveInputSchema,
  confirmArchiveResultSchema,
  type FleetWorkspace,
  findArchiveCandidatesInputSchema,
  findArchiveCandidatesResultSchema,
  listFleetWorkspacesInputSchema,
  listFleetWorkspacesResultSchema,
  proposeArchiveInputSchema,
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

/** Archives at once per confirmation; each one stops sessions and removes a worktree. */
const ARCHIVE_CONCURRENCY = 3;

type Services = Context['appContext']['services'];

/** Live workspaces of every project except the Chief of Staff's own, as the rule reads them. */
async function loadArchiveFacts(services: Services, projectId?: string) {
  const projects = (await services.projectManagementService.list({ isArchived: false })).filter(
    (project) =>
      project.kind !== ProjectKind.CHIEF_OF_STAFF &&
      (projectId === undefined || project.id === projectId)
  );
  const facts: ArchiveRuleFacts[] = [];
  for (const project of projects) {
    for (const row of await services.workspaceQueryService.fleetForProject(project.id)) {
      const { workspace, derivedState, pendingRequestType } = row;
      facts.push({
        workspaceId: workspace.id,
        name: workspace.name,
        projectId: project.id,
        projectName: project.name,
        status: workspace.status,
        createdAt: workspace.createdAt,
        lastActivityAt: row.lastActivityAt,
        isWorking: derivedState.isWorking,
        hasPendingRequest: pendingRequestType !== null,
        boardColumn: derivedState.kanbanColumn,
        pullRequestStates: workspace.prs.map((pr) => pr.state),
        worktreePath: workspace.worktreePath,
      });
    }
  }
  return facts;
}

function factsKey(facts: ArchiveRuleFacts): CursorKey {
  return {
    lastSeen: Date.parse(facts.lastActivityAt ?? facts.createdAt.toISOString()),
    workspaceId: facts.workspaceId,
  };
}

function ruleDeps(services: Services): ArchiveRuleDeps {
  return {
    getMergedPrHeads: (workspaceId) => services.workspaceQueryService.mergedPrHeadShas(workspaceId),
    getUnsavedWork: (worktreePath, savedHeads) =>
      services.gitOpsService.getUnsavedWork(worktreePath, savedHeads),
    now: () => Date.now(),
  };
}

/** Evaluates the rule for named workspaces, now; unknown IDs are rejected. */
async function evaluateIds(services: Services, ids: string[], idleForDays: number) {
  const byId = new Map(
    (await loadArchiveFacts(services)).map((facts) => [facts.workspaceId, facts])
  );
  const deps = ruleDeps(services);
  const limit = createConcurrencyLimit(ARCHIVE_CONCURRENCY);
  return Promise.all(
    [...new Set(ids)].map((id) =>
      limit(async () => {
        const facts = byId.get(id);
        if (!facts) {
          return { id, eligible: false as const, reason: 'Workspace not found or not archivable.' };
        }
        const evaluation = await evaluateArchiveCandidate(facts, idleForDays, deps);
        return evaluation.eligible
          ? { id, eligible: true as const, candidate: evaluation.candidate, facts }
          : { id, eligible: false as const, reason: evaluation.reason };
      })
    )
  );
}

async function buildProposal(services: Services, ids: string[], idleForDays: number) {
  const evaluated = await evaluateIds(services, ids, idleForDays);
  return {
    type: 'archive_proposal' as const,
    idleForDays,
    items: evaluated.flatMap((entry) => (entry.eligible ? [entry.candidate] : [])),
    rejected: evaluated.flatMap((entry) =>
      entry.eligible ? [] : [{ workspaceId: entry.id, reason: entry.reason }]
    ),
  };
}

/**
 * One workspace's rule facts as they are now, or why it cannot be archived.
 * Read per workspace, inside its archive slot, so the check is as close to the
 * archive as the pipeline allows.
 */
async function freshArchiveFacts(services: Services, id: string) {
  const workspace = await services.workspaceDataService.findByIdWithProject(id);
  if (!workspace) {
    return { reason: 'Workspace not found.' };
  }
  if (workspace.project.kind === ProjectKind.CHIEF_OF_STAFF) {
    return { reason: 'Workspaces of the Chief of Staff project are never archived here.' };
  }
  const facts = (await loadArchiveFacts(services, workspace.projectId)).find(
    (candidate) => candidate.workspaceId === id
  );
  if (!facts) {
    return { reason: 'Workspace not found or not archivable.' };
  }
  return { workspace, facts };
}

export const chiefOfStaffRouter = router({
  findArchiveCandidates: trustedLocalProcedure
    .input(findArchiveCandidatesInputSchema)
    .output(findArchiveCandidatesResultSchema)
    .query(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const services = ctx.appContext.services;
      // A keyset cursor: it names the last workspace scanned, so a workspace
      // that becomes active between pages cannot shift the next page.
      const after = parseCursor(input.cursor);
      const rows = (await loadArchiveFacts(services, input.projectId))
        .filter((facts) => after === null || compareKeys(factsKey(facts), after) > 0)
        .sort((a, b) => compareKeys(factsKey(a), factsKey(b)));
      const deps = ruleDeps(services);
      const items: ArchiveCandidate[] = [];
      // A page may scan past many workspaces that fail the rule before it fills.
      let scanned = 0;
      while (scanned < rows.length && items.length < input.limit) {
        const facts = rows[scanned] as ArchiveRuleFacts;
        scanned += 1;
        const evaluation = await evaluateArchiveCandidate(facts, input.idleForDays, deps);
        if (evaluation.eligible) {
          items.push(evaluation.candidate);
        }
      }
      requireCurrent(isCurrent);
      const last = rows[scanned - 1];
      return {
        items,
        nextCursor: last && scanned < rows.length ? encodeCursor(factsKey(last)) : null,
      };
    }),

  // Drafts only. Nothing is stored and nothing is archived: the card's click
  // calls confirmArchive, which re-checks every workspace.
  proposeArchive: trustedLocalProcedure
    .input(proposeArchiveInputSchema)
    .output(archiveProposalSchema)
    .mutation(async ({ ctx, input }) => {
      const { isCurrent } = authorize(ctx);
      const proposal = await buildProposal(
        ctx.appContext.services,
        input.workspaceIds,
        input.idleForDays
      );
      requireCurrent(isCurrent);
      return proposal;
    }),

  // What the card displays: the server's own current view of each workspace, so
  // text in a tool result can never label a row. Read-only, for the card.
  describeArchive: trustedLocalProcedure
    .input(archiveProposalReferenceSchema)
    .output(archiveProposalSchema)
    .query(({ ctx, input }) =>
      buildProposal(ctx.appContext.services, input.workspaceIds, input.idleForDays)
    ),

  // Called by the confirmation card only. It takes no grant and no tool exposes
  // it; the rule is re-evaluated here, so the IDs it receives are requests, not
  // authority.
  confirmArchive: trustedLocalProcedure
    .input(confirmArchiveInputSchema)
    .output(confirmArchiveResultSchema)
    .mutation(async ({ ctx, input }) => {
      const services = ctx.appContext.services;
      const deps = ruleDeps(services);
      const limit = createConcurrencyLimit(ARCHIVE_CONCURRENCY);
      // Each ID is checked and archived in the same slot, so the last of 100 is
      // not archived minutes after a check made at the start.
      const results = await Promise.all(
        [...new Set(input.workspaceIds)].map((workspaceId) =>
          limit(async (): Promise<ConfirmArchiveResult['results'][number]> => {
            try {
              const fresh = await freshArchiveFacts(services, workspaceId);
              if (!fresh.facts) {
                return { workspaceId, outcome: 'skipped', reason: fresh.reason };
              }
              const evaluation = await evaluateArchiveCandidate(
                fresh.facts,
                input.idleForDays,
                deps
              );
              if (!evaluation.eligible) {
                return { workspaceId, outcome: 'skipped', reason: evaluation.reason };
              }
              await services.archiveWorkspace(fresh.workspace, {}, services);
              return { workspaceId, outcome: 'archived' };
            } catch (error) {
              return {
                workspaceId,
                outcome: 'failed',
                error: error instanceof Error ? error.message : String(error),
              };
            }
          })
        )
      );
      return { results };
    }),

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
});
