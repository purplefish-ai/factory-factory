import { type ConcurrencyLimit, createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import { toError } from '@/backend/lib/error-utils';
import { buildWorkspaceSessionSummaries } from '@/backend/lib/session-summaries';
import { assembleWorkspaceDerivedState } from '@/backend/lib/workspace-derived-state';
import { createLogger } from '@/backend/services/logger.service';
import { projectAccessor } from '@/backend/services/workspace/resources/project.accessor';
import { workspaceBranchCleanupAccessor } from '@/backend/services/workspace/resources/workspace-branch-cleanup.accessor';
import { workspacePrAccessor } from '@/backend/services/workspace/resources/workspace-pr.accessor';
import { workspaceAccessor } from '@/backend/services/workspace/resources/workspace.accessor';
import type {
  WorkspaceGitHubBridge,
  WorkspacePRSnapshotBridge,
  WorkspaceQuerySessionBridge,
} from '@/backend/services/workspace/service/bridges';
import { projectWorkspaceSummary } from '@/backend/services/workspace/service/query/workspace-summary-projector';
import { computePendingRequestType } from '@/backend/services/workspace/service/state/pending-request-type';
import {
  deriveLastActivityAt,
  toWorkspaceDerivedStateInput,
} from '@/backend/services/workspace/service/state/workspace-read-state';
import { gitOpsService } from '@/backend/services/workspace/service/worktree/git-ops.service';
import { deriveWorkspaceSidebarStatus, WorkspaceStatus } from '@/shared/core';
import { hasWorkingSessionSummary } from '@/shared/session-runtime';

const logger = createLogger('workspace-query');

// Limit concurrent git operations to prevent resource exhaustion.
const DEFAULT_GIT_CONCURRENCY = 3;
const gitConcurrencyLimit = createConcurrencyLimit(DEFAULT_GIT_CONCURRENCY);

// Cache TTL for GitHub review requests (expensive API call)
const REVIEW_CACHE_TTL_MS = 60_000; // 1 minute cache

export interface WorkspaceGitStats {
  total: number;
  additions: number;
  deletions: number;
  hasUncommitted: boolean;
}

class WorkspaceQueryService {
  /** Cached GitHub review count (DOM-04: moved from module scope to instance field) */
  private cachedReviewCount: { count: number; fetchedAt: number } | null = null;
  private reviewCountRefreshPromise: Promise<number> | null = null;
  private readonly prStatusSyncProjectsInFlight = new Set<string>();
  private readonly manualPRSyncLimits = new Map<string, ConcurrencyLimit>();
  private readonly gitStatsWarmsInFlight = new Set<string>();

  private sessionBridge: WorkspaceQuerySessionBridge | null = null;
  private githubBridge: WorkspaceGitHubBridge | null = null;
  private prSnapshotBridge: WorkspacePRSnapshotBridge | null = null;

  configure(bridges: {
    session: WorkspaceQuerySessionBridge;
    github: WorkspaceGitHubBridge;
    prSnapshot: WorkspacePRSnapshotBridge;
  }): void {
    this.sessionBridge = bridges.session;
    this.githubBridge = bridges.github;
    this.prSnapshotBridge = bridges.prSnapshot;
  }

  private get session(): WorkspaceQuerySessionBridge {
    if (!this.sessionBridge) {
      throw new Error(
        'WorkspaceQueryService not configured: session bridge missing. Call configure() first.'
      );
    }
    return this.sessionBridge;
  }

  private get github(): WorkspaceGitHubBridge {
    if (!this.githubBridge) {
      throw new Error(
        'WorkspaceQueryService not configured: github bridge missing. Call configure() first.'
      );
    }
    return this.githubBridge;
  }

  private get prSnapshot(): WorkspacePRSnapshotBridge {
    if (!this.prSnapshotBridge) {
      throw new Error(
        'WorkspaceQueryService not configured: prSnapshot bridge missing. Call configure() first.'
      );
    }
    return this.prSnapshotBridge;
  }

  async filterReviewRequests<T extends { url: string }>(prs: T[]): Promise<T[]> {
    if (prs.length === 0) {
      return prs;
    }

    const associations = await workspacePrAccessor.findReviewRequestAssociations(
      prs.map((pr) => pr.url)
    );
    const archived = new Set<string>();
    const live = new Set<string>();
    for (const { url, workspace } of associations) {
      if (
        workspace.status === WorkspaceStatus.ARCHIVING ||
        workspace.status === WorkspaceStatus.ARCHIVED
      ) {
        archived.add(url);
      } else {
        live.add(url);
      }
    }
    return prs.filter((pr) => !archived.has(pr.url) || live.has(pr.url));
  }

  refreshReviewCount(): Promise<number> {
    if (this.reviewCountRefreshPromise !== null) {
      return this.reviewCountRefreshPromise;
    }

    const refreshPromise = Promise.resolve()
      .then(() => this.github.checkHealth())
      .then(async (health) => {
        if (!(health.isInstalled && health.isAuthenticated)) {
          return this.cachedReviewCount?.count ?? 0;
        }

        const prs = await this.github.listReviewRequests();
        const count = prs.filter((pr) => pr.reviewDecision !== 'APPROVED').length;
        this.cachedReviewCount = {
          count,
          fetchedAt: Date.now(),
        };
        return count;
      })
      .catch((error) => {
        logger.debug('Failed to fetch review count', {
          error: error instanceof Error ? error.message : String(error),
        });
        return this.cachedReviewCount?.count ?? 0;
      })
      .finally(() => {
        this.reviewCountRefreshPromise = null;
      });

    this.reviewCountRefreshPromise = refreshPromise;
    return refreshPromise;
  }

  getCachedReviewCount(): number | undefined {
    return this.cachedReviewCount?.count;
  }

  refreshReviewCountIfStale(): void {
    const now = Date.now();
    const isStale =
      !this.cachedReviewCount || now - this.cachedReviewCount.fetchedAt >= REVIEW_CACHE_TTL_MS;
    if (isStale) {
      void this.refreshReviewCount();
    }
  }

  /**
   * Load a project's live workspaces together with everything derived from
   * them, newest first.
   *
   * One accessor call and one derivation pass behind every project-scoped
   * list. The sidebar and the board each used to run their own copy of this
   * over the same rows, which paid for the query twice on every project view
   * and left two places for the derived state to drift apart.
   */
  private async deriveProjectWorkspaces(projectId: string) {
    const [project, workspaces] = await Promise.all([
      projectAccessor.findById(projectId),
      workspaceAccessor.findByProjectIdWithSessions(projectId, {
        excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
      }),
    ]);
    const defaultBranch = project?.defaultBranch ?? 'main';

    // Get all pending requests from active sessions
    const allPendingRequests = this.session.getAllPendingRequests();

    const derived = workspaces
      .map((workspace) => {
        // `hasWorkingSessionSummary` is the predicate the snapshot store and
        // reconciliation use. A narrower signal here (prompt-in-flight alone,
        // say) would make this query and the live snapshot stream disagree
        // about a session that is alive between prompts.
        const sessionSummaries = buildWorkspaceSessionSummaries(
          workspace.agentSessions ?? [],
          (sessionId) => this.session.getRuntimeSnapshot(sessionId),
          allPendingRequests
        );
        const pendingRequestType = computePendingRequestType(sessionSummaries);
        // Placement reads the same cached stats the row reports, so a card
        // never shows a diff badge from one value and a column from another.
        const gitStats = this.readCachedGitStats(workspace.worktreePath, defaultBranch);
        const derivedState = assembleWorkspaceDerivedState(
          toWorkspaceDerivedStateInput(
            { ...workspace, hasMergeConflict: workspace.prHasMergeConflict, gitStats },
            {
              sessionSummaries,
              sessionIsWorking: hasWorkingSessionSummary(sessionSummaries),
              pendingRequestType,
            }
          ),
          {
            deriveSidebarStatus: deriveWorkspaceSidebarStatus,
          }
        );

        return { workspace, sessionSummaries, pendingRequestType, derivedState, gitStats };
      })
      .sort((a, b) => b.workspace.createdAt.getTime() - a.workspace.createdAt.getTime());
    return { defaultBranch, derived };
  }

  private readCachedGitStats(
    worktreePath: string | null,
    defaultBranch: string
  ): WorkspaceGitStats | null {
    return worktreePath
      ? gitOpsService.getCachedWorkspaceGitStats(worktreePath, defaultBranch)
      : null;
  }

  /**
   * Warm the Git stats of workspaces whose cached stats missed, in the
   * background.
   *
   * Deliberately does not await the misses. A worktree's stats cost several
   * `git` spawns, so a project with dozens of live workspaces used to
   * serialize dozens of those behind this one query and the Kanban held its
   * loading state until the last one finished. `gitStats` is a reconciliation
   * field: the snapshot poll recomputes it for every live workspace and
   * streams it into the same client cache this response seeds, so a miss here
   * resolves on its own moments later. Returning null for it costs a card its
   * diff badge, and the Needs attention placement unmerged changes earn,
   * until then; awaiting it cost the whole board.
   */
  private warmMissingGitStats(
    derived: Array<{ workspace: { worktreePath: string | null }; gitStats: unknown }>,
    defaultBranch: string
  ): void {
    for (const { workspace, gitStats } of derived) {
      if (workspace.worktreePath && !gitStats) {
        this.warmGitStats(workspace.worktreePath, defaultBranch);
      }
    }
  }

  /**
   * Recompute one worktree's stats off the response path.
   *
   * Keyed in-flight tracking so a board that refetches while a warm is still
   * running does not queue a second `git` run behind the first — the poll
   * interval is shorter than a cold recompute takes under load.
   */
  private warmGitStats(worktreePath: string, defaultBranch: string): void {
    const key = `${worktreePath}\0${defaultBranch}`;
    if (this.gitStatsWarmsInFlight.has(key)) {
      return;
    }
    this.gitStatsWarmsInFlight.add(key);

    void gitConcurrencyLimit(() => gitOpsService.getWorkspaceGitStats(worktreePath, defaultBranch))
      .catch((error: unknown) => {
        logger.debug('Failed to warm git stats for worktree', {
          worktreePath,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        this.gitStatsWarmsInFlight.delete(key);
      });
  }

  /**
   * Every live workspace in one project, derived exactly as the board derives
   * it, from cached data only: no Git, no GitHub. For the Chief of Staff tools.
   */
  async fleetForProject(projectId: string) {
    const { derived } = await this.deriveProjectWorkspaces(projectId);
    return derived.map(({ workspace, pendingRequestType, derivedState, gitStats }) => ({
      workspace,
      pendingRequestType,
      derivedState,
      gitStats,
      lastActivityAt: deriveLastActivityAt(workspace),
    }));
  }

  /** Count the same live columns as the board without warming Git or GitHub data. */
  async boardCountsForProject(projectId: string) {
    const { derived } = await this.deriveProjectWorkspaces(projectId);
    return {
      working: derived.filter(({ derivedState }) => derivedState.kanbanColumn === 'WORKING').length,
      waiting: derived.filter(({ derivedState }) => derivedState.kanbanColumn === 'WAITING').length,
    };
  }

  /**
   * The single project-scoped workspace list, shared by the sidebar and the
   * Kanban board.
   *
   * Returns one row per live workspace carrying the union of what those
   * surfaces render; each picks its own fields client-side. In particular the
   * list is not pre-filtered by Kanban column — `kanbanColumn` is null for a
   * workspace the board excludes, and the board filters on it — so both
   * surfaces stay views of the same array instead of separate fetches that can
   * disagree.
   */
  async listForProject(projectId: string) {
    const { defaultBranch, derived } = await this.deriveProjectWorkspaces(projectId);
    this.warmMissingGitStats(derived, defaultBranch);

    // Stale-while-revalidate: return cached count immediately, refresh in background if stale.
    const reviewCount = this.getCachedReviewCount() ?? 0;
    this.refreshReviewCountIfStale();

    return {
      workspaces: derived.map(
        ({ workspace, sessionSummaries, pendingRequestType, derivedState, gitStats }) =>
          projectWorkspaceSummary(workspace, {
            sessionSummaries,
            pendingRequestType,
            derivedState,
            gitStats,
            lastActivityAt: deriveLastActivityAt(workspace),
          })
      ),
      reviewCount,
    };
  }

  /**
   * Refresh one workspace's PRs. Without `force` (page-load syncs) the refresh
   * respects the automatic throttles; `force` is for explicit user requests.
   */
  async syncPRStatus(workspaceId: string, options: { force?: boolean } = {}) {
    let limit = this.manualPRSyncLimits.get(workspaceId);
    if (!limit) {
      limit = createConcurrencyLimit(1);
      this.manualPRSyncLimits.set(workspaceId, limit);
    }
    try {
      return await limit(() => this.syncPRStatusSerial(workspaceId, options.force ?? false));
    } finally {
      if (limit.activeCount === 0 && limit.pendingCount === 0) {
        this.manualPRSyncLimits.delete(workspaceId);
      }
    }
  }

  private async syncPRStatusSerial(workspaceId: string, force: boolean) {
    const workspace = await workspaceAccessor.findById(workspaceId);
    if (!workspace) {
      throw new Error('Workspace not found');
    }

    if (!workspace.prs.length) {
      await workspacePrAccessor.resetDiscoveryBackoff(workspaceId);
      return { success: false, reason: 'no_pr_url' as const };
    }

    const previousPrState = workspace.prState;
    const prResult = await this.prSnapshot.refreshWorkspace(workspaceId, { force });
    if (!prResult.success) {
      logger.warn('PR status refresh failed for one or more associations', {
        workspaceId,
        reason: prResult.reason ?? 'unknown',
      });
    }
    // A sibling refresh can fail after another PR has persisted a transition.
    // Read the committed state before deciding whether the whole sync failed.
    const refreshedWorkspace = await workspaceAccessor.findById(workspaceId);
    if (!refreshedWorkspace) {
      throw new Error('Workspace not found');
    }
    if (!prResult.success && refreshedWorkspace.prState === previousPrState) {
      return { success: false, reason: 'fetch_failed' as const };
    }

    logger.info('PR status synced manually', {
      workspaceId,
      prState: refreshedWorkspace.prState,
      refreshSucceeded: prResult.success,
    });

    return { success: true, prState: refreshedWorkspace.prState, previousPrState };
  }

  /**
   * Refresh PRs for every live workspace in a project. Without `force` (the
   * app-load/project-switch sweep) merged PRs, recently closed PRs and PRs
   * observed in the last 90 seconds are skipped; the Kanban sync button forces.
   */
  async syncAllPRStatuses(projectId: string, options: { force?: boolean } = {}) {
    const force = options.force ?? false;
    // An automatic sweep in flight must not swallow an explicit sync request.
    const syncKey = `${force ? 'manual' : 'automatic'}:${projectId}`;
    if (this.prStatusSyncProjectsInFlight.has(syncKey)) {
      logger.info('Batch PR status sync already in flight for project, skipping', {
        projectId,
        force,
      });
      return { queued: 0 };
    }

    this.prStatusSyncProjectsInFlight.add(syncKey);

    try {
      const workspaces = await workspaceAccessor.findByProjectIdWithSessions(projectId, {
        excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
      });

      const workspacesWithPRs = workspaces.filter((w) => w.prs.length > 0);

      if (workspacesWithPRs.length === 0) {
        this.prStatusSyncProjectsInFlight.delete(syncKey);
        return { queued: 0 };
      }

      // Fire-and-forget: results are pushed to clients via WebSocket as each call completes.
      Promise.all(
        workspacesWithPRs.map((workspace) =>
          gitConcurrencyLimit(() => this.prSnapshot.refreshWorkspace(workspace.id, { force }))
        )
      )
        .then(() => logger.info('Batch PR status sync completed', { projectId }))
        .catch((err) => logger.error('Batch PR status sync failed', toError(err), { projectId }))
        .finally(() => {
          this.prStatusSyncProjectsInFlight.delete(syncKey);
        });

      return { queued: workspacesWithPRs.length };
    } catch (error) {
      this.prStatusSyncProjectsInFlight.delete(syncKey);
      throw error;
    }
  }

  /** Head commits recorded for the workspace's merged pull requests; empty when none are known. */
  mergedPrHeadShas(workspaceId: string): Promise<string[]> {
    return workspaceBranchCleanupAccessor.listMergedPrHeadShas(workspaceId);
  }

  async hasChanges(workspaceId: string): Promise<boolean> {
    const workspace = await workspaceAccessor.findByIdWithProject(workspaceId);
    if (!(workspace?.worktreePath && workspace.project)) {
      return false;
    }

    try {
      const stats = await gitOpsService.getWorkspaceGitStats(
        workspace.worktreePath,
        workspace.project.defaultBranch ?? 'main'
      );
      return stats !== null && (stats.total > 0 || stats.hasUncommitted);
    } catch {
      return false;
    }
  }
}

export const workspaceQueryService = new WorkspaceQueryService();
