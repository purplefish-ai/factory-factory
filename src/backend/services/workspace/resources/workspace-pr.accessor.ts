import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/backend/db';
import type { PRDiscoveryClaim, WorkspacePRIdentity } from '@/backend/services/workspace/types';
import type { CIStatus, PRState } from '@/shared/core';
import { shouldPollPR } from '@/shared/pr-polling';
import { reducePRObservation } from '@/shared/pr-trigger-policy';
import type { PRObservation, PRTarget } from '@/shared/schemas/pr-event.schema';
import {
  prFactPayloadSchema,
  prObservationSchema,
  prStoredObservationSchema,
} from '@/shared/schemas/pr-event.schema';
import {
  deriveWorkspacePRSelection,
  selectWorkspacePR,
  type WorkspacePullRequest,
} from '@/shared/workspace-pr';
import { deriveWorkspacePRSummary } from '@/shared/workspace-pr-summary';
import { Prisma as PrismaValues } from '@prisma-gen/client';
import type { Prisma, WorkspacePR, WorkspaceStatus } from '@prisma-gen/client';
import { workspacePrDiscoveryAccessor } from './workspace-pr-discovery.accessor';
import { workspacePrEventAccessor } from './workspace-pr-event.accessor';
import {
  findPRIdsWithoutObservation,
  withObservationPresence,
} from './workspace-pr-observation-presence';

export interface WorkspacePRFields {
  title?: string | null;
  headRefName?: string | null;
  baseRefName?: string | null;
  prUrl: string | null;
  prNumber: number | null;
  prState: PRState;
  prReviewState: string | null;
  prCiStatus: CIStatus;
  /**
   * GitHub's `mergeStateStatus == DIRTY`. Cached because `deriveRatchetState`
   * needs it and nothing else persisted it: the ratchet used to fold a conflict
   * straight into `RatchetState.MERGE_CONFLICT` and store only that.
   */
  prHasMergeConflict: boolean;
  prUpdatedAt: Date | null;
  prDiscoveryLastCheckedAt: Date | null;
  prDiscoveryRetryCount: number;
  prDiscoveryNextCheckAt: Date | null;
  prCiFailedAt: Date | null;
  prCiLastNotifiedAt: Date | null;
  prReviewLastCheckedAt: Date | null;
  prReviewLastCommentId: string | null;
}

/**
 * What a workspace with no PR row reads as. Matches the column defaults, so it
 * is the same answer the old `Workspace` columns gave a freshly created row.
 *
 * A row is created with every workspace (see `workspaceAccessor.create`) and the
 * split migration backfilled every existing one, so this covers data that
 * arrived by another route — a pre-split backup restored, say — rather than an
 * expected state.
 */
export const WORKSPACE_PR_DEFAULTS: WorkspacePRFields = {
  prUrl: null,
  prNumber: null,
  prState: 'NONE',
  prReviewState: null,
  prCiStatus: 'UNKNOWN',
  prHasMergeConflict: false,
  prUpdatedAt: null,
  prDiscoveryLastCheckedAt: null,
  prDiscoveryRetryCount: 0,
  prDiscoveryNextCheckAt: null,
  prCiFailedAt: null,
  prCiLastNotifiedAt: null,
  prReviewLastCheckedAt: null,
  prReviewLastCommentId: null,
};

/**
 * The persisted row as joined onto a workspace read. Workspace reads omit the
 * normalized `observation` (review bodies included); only PR polling and event
 * derivation read it, through their own queries.
 */
export type WorkspacePRRow = Omit<WorkspacePR, 'observation'>;

/** Flatten a joined PR row onto the caller-facing field names. */
export function flattenWorkspacePR(pr: WorkspacePRRow | null | undefined): WorkspacePRFields {
  if (!pr) {
    return { ...WORKSPACE_PR_DEFAULTS };
  }
  return {
    prUrl: pr.url,
    prNumber: pr.number,
    prState: pr.state,
    prReviewState: pr.reviewState,
    prCiStatus: pr.ciStatus,
    prHasMergeConflict: pr.hasMergeConflict,
    prUpdatedAt: pr.syncedAt,
    prDiscoveryLastCheckedAt: null,
    prDiscoveryRetryCount: 0,
    prDiscoveryNextCheckAt: null,
    prCiFailedAt: pr.ciFailedAt,
    prCiLastNotifiedAt: pr.ciLastNotifiedAt,
    prReviewLastCheckedAt: pr.reviewLastCheckedAt,
    prReviewLastCommentId: pr.reviewLastCommentId,
  };
}

/** Collection facts are authoritative; the scalar link selects an active association. */
export function projectWorkspacePRCollection(
  rows: WorkspacePRRow[],
  enabled: boolean,
  allAssociationsIncluded = false
) {
  const attached = rows.filter((pr) => !pr.detachedAt);
  const prs = attached.map(serializeWorkspacePR);
  const prSummary = deriveWorkspacePRSummary(prs, enabled);
  return {
    ...flattenWorkspacePR(selectWorkspacePR(attached)),
    prs,
    // Detached rows retain their revision so removal also advances collection freshness.
    // Attached-only reads cannot prove membership freshness and must omit this fence.
    ...(allAssociationsIncluded
      ? { prCollectionRevision: rows.reduce((total, pr) => total + pr.revision + 1, 0) }
      : {}),
    ...deriveWorkspacePRSelection(prs),
    prSummary,
    prState: prSummary.state,
    prCiStatus: prSummary.ciStatus,
    prHasMergeConflict: prSummary.hasMergeConflict,
    ratchetState: prSummary.ratchetState,
  };
}

export function serializeWorkspacePR(pr: WorkspacePRRow): WorkspacePullRequest {
  return {
    id: pr.id,
    url: pr.url,
    number: pr.number,
    title: pr.title,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    state: pr.state,
    reviewState: pr.reviewState,
    ciStatus: pr.ciStatus,
    hasMergeConflict: pr.hasMergeConflict,
    syncedAt: pr.syncedAt?.toISOString() ?? null,
    completionDismissed: pr.completionDismissed,
    revision: pr.revision,
    transitionSequence: pr.transitionSequence,
  };
}

const reattachmentFields = {
  completionDismissed: false,
  terminalObservedAt: null,
  detachedAt: null,
  state: 'NONE',
  number: null,
  reviewState: null,
  ciStatus: 'UNKNOWN',
  hasMergeConflict: false,
  syncedAt: null,
  ciFailedAt: null,
  ciLastNotifiedAt: null,
  reviewLastCheckedAt: null,
  reviewLastCommentId: null,
  observation: PrismaValues.DbNull,
  revision: { increment: 1 },
} satisfies Prisma.WorkspacePRUpdateInput;

const PR_URL_PATTERN = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/i;

/** GitHub host/owner/repo are case-insensitive, so URL casing variants name one PR. */
function prUrlKey(url: string): string {
  const match = PR_URL_PATTERN.exec(url);
  return match ? `${match[1]}/${match[2]}/${match[3]}/pull/${match[4]}`.toLowerCase() : url;
}

/** Exact-match prefilter for `prUrlKey`: the PR number suffix has no letters to fold. */
function prUrlSuffix(url: string): string {
  const number = PR_URL_PATTERN.exec(url)?.[4];
  return number ? `/pull/${number}` : url;
}

const REVIEW_LOOKUP_CHUNK = 200;
const PR_ASSOCIATION_LOOKUP_CHUNK = 200;

type PRUrlRow = { id: string; url: string; detachedAt: Date | null; syncedAt: Date | null };
const prAssociationRowsSchema = z.array(
  z.object({
    id: z.string(),
    url: z.string(),
    detachedAt: z.coerce.date().nullable(),
    syncedAt: z.coerce.date().nullable(),
  })
);

/** Load a workspace's associations once so a batch of URLs reuses them. */
function loadPRUrlRows(tx: Prisma.TransactionClient, workspaceId: string): Promise<PRUrlRow[]> {
  return tx.workspacePR.findMany({
    where: { workspaceId },
    select: { id: true, url: true, detachedAt: true, syncedAt: true },
    orderBy: { id: 'asc' },
  });
}

/** Prefer a live association, then the exact URL, over a detached casing variant. */
function findEquivalentPR(rows: PRUrlRow[], url: string): PRUrlRow | null {
  const key = prUrlKey(url);
  const matches = rows.filter((row) => prUrlKey(row.url) === key);
  return (
    matches.find((row) => row.detachedAt === null) ??
    matches.find((row) => row.url === url) ??
    matches[0] ??
    null
  );
}

export type WorkspacePRRecord = WorkspacePR;

type ToolDiscoveredPRAttachment =
  | { outcome: 'attached'; prId: string }
  | { outcome: 'detached'; prId: string }
  | { outcome: 'already_linked'; prId: string; syncedAt: Date | null }
  | { outcome: 'workspace_unavailable' };

function completionDismissalUpdate(row: WorkspacePR, observation: PRObservation) {
  if (observation.prState !== 'MERGED' && observation.prState !== 'CLOSED') {
    return { completionDismissed: false, terminalObservedAt: null };
  }
  return row.state !== observation.prState
    ? { completionDismissed: false, terminalObservedAt: new Date(observation.observedAt) }
    : {};
}

class WorkspacePRAccessor {
  /** User follow-ups retire only terminal facts already observed at admission. */
  async dismissCompletedPRs(workspaceId: string, acceptedAt: Date) {
    const result = await prisma.workspacePR.updateMany({
      where: {
        workspaceId,
        detachedAt: null,
        completionDismissed: false,
        state: { in: ['MERGED', 'CLOSED'] },
        OR: [{ terminalObservedAt: null }, { terminalObservedAt: { lte: acceptedAt } }],
        workspace: { status: { notIn: ['ARCHIVING', 'ARCHIVED'] } },
      },
      data: { completionDismissed: true, revision: { increment: 1 } },
    });
    return result.count > 0;
  }
  /** Detached associations also retain results until the workspace cascade. */
  listForDeletion(tx: Prisma.TransactionClient, workspaceId: string) {
    return tx.workspacePR.findMany({
      where: { workspaceId },
      select: { url: true, number: true },
      orderBy: { id: 'asc' },
    });
  }
  /** Matches casing variants and reports each association under the requested URL. */
  async findReviewRequestAssociations(urls: string[]) {
    const suffixes = [...new Set(urls.map(prUrlSuffix))];
    const rows: { url: string; workspace: { status: WorkspaceStatus } }[] = [];
    // One OR branch per suffix; chunk to stay below SQLite's expression-depth limit.
    for (let i = 0; i < suffixes.length; i += REVIEW_LOOKUP_CHUNK) {
      const chunk = suffixes.slice(i, i + REVIEW_LOOKUP_CHUNK);
      rows.push(
        ...(await prisma.workspacePR.findMany({
          where: { detachedAt: null, OR: chunk.map((suffix) => ({ url: { endsWith: suffix } })) },
          select: { url: true, workspace: { select: { status: true } } },
        }))
      );
    }
    return urls.flatMap((url) => {
      const key = prUrlKey(url);
      return rows
        .filter((row) => prUrlKey(row.url) === key)
        .map((row) => ({ url, workspace: row.workspace }));
    });
  }

  acceptMonitoredObservation(input: {
    target: PRTarget;
    expectedPrRevision: number;
    observation: PRObservation;
    expectedEventEpoch: number;
  }) {
    const observation = prObservationSchema.parse(input.observation);
    const titleFields = observation.title !== undefined ? { title: observation.title } : {};
    return prisma.$transaction(async (tx) => {
      const row = await tx.workspacePR.findFirst({
        where: {
          id: input.target.prId,
          workspaceId: input.target.workspaceId,
          detachedAt: null,
          revision: input.expectedPrRevision,
        },
      });
      const config = await tx.workspacePRMonitoring.findUnique({
        where: { workspaceId: input.target.workspaceId },
      });
      if (
        !row ||
        row.url !== observation.url ||
        !config ||
        config.eventEpoch !== input.expectedEventEpoch
      ) {
        return { applied: false, eventIds: [] };
      }
      // A stored blob an earlier or later build wrote differently must not stop
      // observation: an unreadable baseline restarts the comparison, and an
      // unreadable fact is left for delivery to discard.
      const baseline =
        row.observationEpoch === config.eventEpoch
          ? prStoredObservationSchema.safeParse(row.observation)
          : null;
      const previous = baseline?.success ? baseline.data : null;
      const unreadable = {
        baseline: baseline?.success === false && row.observation !== null,
        eventIds: [] as string[],
      };
      const rows = await workspacePrEventAccessor.listForPR(tx, row.id, config.eventEpoch);
      const events = rows.flatMap((e) => {
        const payload = prFactPayloadSchema.safeParse(e.payload);
        if (!payload.success) {
          unreadable.eventIds.push(e.id);
          return [];
        }
        return [{ ...e, kind: payload.data.kind, payload: payload.data }];
      });
      const reduction = reducePRObservation({
        hashIdentity: (identity) => createHash('sha256').update(identity).digest('hex'),
        target: input.target,
        previous,
        current: observation,
        transitionSequence: row.transitionSequence,
        eventEpoch: config.eventEpoch,
        pendingEvents: events.filter((e) => e.state === 'PENDING' && !e.deliveryId),
        deliveredEvents: events.filter((e) => e.state === 'DELIVERED'),
        inFlightEvents: events.filter(
          (e) => (e.state === 'DISPATCHING' || e.state === 'PENDING') && Boolean(e.deliveryId)
        ),
      });
      const completion = completionDismissalUpdate(row, observation);
      const updated = await tx.workspacePR.updateMany({
        where: { id: row.id, revision: input.expectedPrRevision, detachedAt: null },
        data: {
          number: observation.number,
          ...titleFields,
          headRefName: observation.headBranch,
          baseRefName: observation.baseBranch,
          state: observation.prState,
          ...completion,
          ciStatus: observation.ciStatus,
          reviewState: observation.reviewState,
          hasMergeConflict: observation.hasMergeConflict,
          syncedAt: new Date(observation.observedAt),
          revision: { increment: 1 },
          observation: reduction.storedObservation,
          transitionSequence: reduction.nextTransitionSequence,
          observationEpoch: config.eventEpoch,
        },
      });
      if (!updated.count) {
        return { applied: false, eventIds: [] };
      }
      // Retire both accepted and in-flight decisions in the observation
      // transaction. Dismissing a completed PR must never revive its turn.
      if (completion.terminalObservedAt) {
        await tx.$executeRaw`UPDATE "AgentSession"
          SET "inferredAction" = NULL, "actionSourceHash" = NULL, "actionTurnId" = NULL, "actionContext" = NULL
          WHERE "workspaceId" = ${row.workspaceId} AND "actionTurnId" IS NOT NULL
            AND COALESCE(json_extract("inferredAction", '$.kind'), '') NOT IN ('reply', 'recovery')
            AND ${row.id} IN (SELECT value FROM json_each("actionContext", '$.prIds'))`;
      }
      if (!config.enabled) {
        return { applied: true, eventIds: [], unreadable };
      }
      await workspacePrEventAccessor.supersede(tx, reduction.supersededEventIds);
      return {
        applied: true,
        eventIds: await workspacePrEventAccessor.insert(
          tx,
          row.workspaceId,
          row.id,
          reduction.events
        ),
        unreadable,
      };
    });
  }
  list(workspaceId: string): Promise<WorkspacePRRecord[]> {
    return prisma.workspacePR.findMany({
      where: { workspaceId, detachedAt: null },
      orderBy: { id: 'asc' },
    });
  }
  listLinkedPage(workspaceId: string, { cursor, limit }: { cursor?: string; limit: number }) {
    return prisma.workspacePR.findMany({
      where: { workspaceId, detachedAt: null, ...(cursor && { id: { gt: cursor } }) },
      select: { id: true, url: true, number: true, title: true, state: true, syncedAt: true },
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
  }
  async findPRAssociationsByUrl(workspaceId: string, urls: readonly string[]) {
    const associations = new Map<string, PRUrlRow | null>();
    const distinctUrls = [...new Set(urls)];
    for (let index = 0; index < distinctUrls.length; index += PR_ASSOCIATION_LOOKUP_CHUNK) {
      const chunk = distinctUrls.slice(index, index + PR_ASSOCIATION_LOOKUP_CHUNK);
      const variants = new Set<string>();
      const exactUrls: string[] = [];
      for (const url of chunk) {
        if (PR_URL_PATTERN.test(url)) {
          const key = prUrlKey(url);
          // Match prUrlKey's scheme, case and optional trailing-slash equivalence.
          variants.add(`https://${key}`);
          variants.add(`https://${key}/`);
          variants.add(`http://${key}`);
          variants.add(`http://${key}/`);
        } else {
          exactUrls.push(url);
        }
      }
      const predicates = [];
      if (variants.size > 0) {
        predicates.push(PrismaValues.sql`lower("url") IN (${PrismaValues.join([...variants])})`);
      }
      if (exactUrls.length > 0) {
        predicates.push(PrismaValues.sql`"url" IN (${PrismaValues.join(exactUrls)})`);
      }
      const rows = prAssociationRowsSchema.parse(
        await prisma.$queryRaw`
        SELECT "id", "url", "detachedAt", "syncedAt" FROM "WorkspacePR"
        WHERE "workspaceId" = ${workspaceId} AND (${PrismaValues.join(predicates, ' OR ')})
        ORDER BY "id" ASC
      `
      );
      for (const url of chunk) {
        associations.set(url, findEquivalentPR(rows, url));
      }
    }
    return associations;
  }
  findByIdentity(target: WorkspacePRIdentity): Promise<WorkspacePRRecord | null> {
    return prisma.workspacePR.findFirst({
      where: { id: target.prId, workspaceId: target.workspaceId, detachedAt: null },
    });
  }
  attach(workspaceId: string, url: string) {
    return prisma.$transaction(async (tx) => {
      const existing = findEquivalentPR(await loadPRUrlRows(tx, workspaceId), url);
      if (existing) {
        if (existing.detachedAt) {
          await tx.workspacePR.update({
            where: { id: existing.id },
            data: reattachmentFields,
          });
        }
        return { prId: existing.id, created: false, reattached: existing.detachedAt !== null };
      }
      const pr = await tx.workspacePR.create({ data: { workspaceId, url } });

      return { prId: pr.id, created: true, reattached: false };
    });
  }
  async attachToolDiscoveredPR(
    workspaceId: string,
    workingDir: string,
    url: string,
    isCurrent?: () => boolean
  ): Promise<ToolDiscoveredPRAttachment> {
    if (isCurrent?.() === false) {
      return { outcome: 'workspace_unavailable' };
    }
    const eligibleWorkspace = {
      id: workspaceId,
      status: 'READY',
      worktreePath: workingDir,
    } as const;
    try {
      return await prisma.$transaction(async (tx) => {
        const workspace = await tx.workspace.findUnique({
          where: eligibleWorkspace,
          select: { id: true },
        });
        if (!workspace) {
          return { outcome: 'workspace_unavailable' };
        }
        const existing = findEquivalentPR(await loadPRUrlRows(tx, workspaceId), url);
        if (isCurrent?.() === false) {
          return { outcome: 'workspace_unavailable' };
        }
        if (existing) {
          return existing.detachedAt
            ? { outcome: 'detached', prId: existing.id }
            : { outcome: 'already_linked', prId: existing.id, syncedAt: existing.syncedAt };
        }
        const pr = await tx.workspacePR.create({
          data: { url, workspace: { connect: eligibleWorkspace } },
          select: { id: true },
        });
        return { outcome: 'attached', prId: pr.id };
      });
    } catch (error) {
      if (error instanceof PrismaValues.PrismaClientKnownRequestError && error.code === 'P2025') {
        return { outcome: 'workspace_unavailable' };
      }
      throw error;
    }
  }
  detach(target: WorkspacePRIdentity) {
    return prisma.$transaction(async (tx) => {
      const result = await tx.workspacePR.updateMany({
        where: { id: target.prId, workspaceId: target.workspaceId, detachedAt: null },
        data: { detachedAt: new Date(), revision: { increment: 1 } },
      });
      if (result.count) {
        await workspacePrEventAccessor.cancelForPR(tx, target.prId);
      }
      return result.count > 0;
    });
  }
  attachDiscoveredPRsIfClaimMatches(workspaceId: string, claim: PRDiscoveryClaim, urls: string[]) {
    return prisma.$transaction(async (tx) => {
      if (!(await workspacePrDiscoveryAccessor.claimMatches(tx, workspaceId, claim))) {
        return [];
      }
      const ids: string[] = [];
      const rows = await loadPRUrlRows(tx, workspaceId);
      for (const url of urls) {
        if (findEquivalentPR(rows, url)) {
          continue;
        }
        const pr = await tx.workspacePR.create({
          data: { workspaceId, url, headRefName: claim.branchName },
        });
        rows.push(pr);

        ids.push(pr.id);
      }
      return ids;
    });
  }
  /**
   * Stale PRs for the scheduler to refresh, as workspace id, PR id and URL. The
   * read loads no blob columns. Prisma cannot compare a PR's observation epoch
   * with its workspace's monitoring epoch, and the terminal policy depends on
   * that comparison, so terminal PRs still match the SQL filter and are dropped
   * here by the same predicate the watcher uses.
   */
  findNeedingSync(staleThresholdMinutes = 5) {
    const now = Date.now();
    const where: Prisma.WorkspacePRWhereInput = {
      detachedAt: null,
      workspace: { status: 'READY' },
      OR: [
        { syncedAt: null },
        { syncedAt: { lt: new Date(now - staleThresholdMinutes * 60_000) } },
      ],
    };
    return prisma.$transaction(async (tx) => {
      const rows = await tx.workspacePR.findMany({
        where,
        select: {
          id: true,
          workspaceId: true,
          url: true,
          state: true,
          syncedAt: true,
          observationEpoch: true,
          workspace: { select: { prMonitoring: { select: { eventEpoch: true } } } },
        },
        orderBy: { syncedAt: 'asc' },
      });
      const missing = await findPRIdsWithoutObservation(
        tx,
        rows.map(({ id }) => id)
      );
      return withObservationPresence(rows, missing)
        .filter((pr) =>
          shouldPollPR(pr, pr.workspace.prMonitoring?.eventEpoch ?? pr.observationEpoch, now)
        )
        .map((pr) => ({ id: pr.workspaceId, prId: pr.id, prUrl: pr.url }));
    });
  }
  findNeedingDiscovery(limit: number, dueAt = new Date()) {
    return workspacePrDiscoveryAccessor.findNeedingDiscovery(limit, dueAt);
  }
  claimDiscoveryAttempt(
    ...args: Parameters<typeof workspacePrDiscoveryAccessor.claimDiscoveryAttempt>
  ) {
    return workspacePrDiscoveryAccessor.claimDiscoveryAttempt(...args);
  }
  resetDiscoveryBackoff(workspaceId: string) {
    return workspacePrDiscoveryAccessor.resetDiscoveryBackoff(workspaceId);
  }
  clearDiscoverySchedule(tx: Prisma.TransactionClient, workspaceId: string) {
    return workspacePrDiscoveryAccessor.clearDiscoverySchedule(tx, workspaceId);
  }
  async attachDiscoveredPRIfClaimMatches(
    workspaceId: string,
    url: string,
    claim: PRDiscoveryClaim,
    _at: Date
  ) {
    return (await this.attachDiscoveredPRsIfClaimMatches(workspaceId, claim, [url])).length > 0;
  }
  async findPRState(workspaceId: string, prId?: string) {
    const rows = await prisma.workspacePR.findMany({
      where: { workspaceId, detachedAt: null, ...(prId ? { id: prId } : {}) },
      orderBy: { id: 'asc' },
    });
    const row = selectWorkspacePR(rows);
    return row ? { prId: row.id, prUrl: row.url, prNumber: row.number, prState: row.state } : null;
  }
}
export const workspacePrAccessor = new WorkspacePRAccessor();
