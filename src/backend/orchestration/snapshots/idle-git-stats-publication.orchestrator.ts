import type { createLogger } from '@/backend/services/logger.service';
import type {
  gitOpsService,
  workspaceDataService,
  workspaceSnapshotStore,
} from '@/backend/services/workspace';

export interface IdleGitStatsPublicationDependencies {
  /** Absent in graphs without worktrees; reconciliation then owns every refresh. */
  gitOpsService?: Pick<typeof gitOpsService, 'refreshWorkspaceGitStats'>;
  workspaceDataService: Pick<typeof workspaceDataService, 'findWorktreeContext'>;
  workspaceSnapshotStore: Pick<typeof workspaceSnapshotStore, 'getByWorkspaceId' | 'upsert'>;
  logger: Pick<ReturnType<typeof createLogger>, 'debug'>;
  /** False once the collector that asked has stopped or been replaced. */
  isCurrent: () => boolean;
}

/**
 * Publish fresh Git stats when a workspace comes to rest.
 *
 * Placement reads unmerged changes from the snapshot's Git stats, which
 * reconciliation otherwise refreshes only once a minute. The turn that just
 * ended may have edited, committed or pushed, so recompute the stats now,
 * past a cache the watcher may not have invalidated yet, rather than leave the
 * card in the wrong column until the next poll. Timestamped before the read so
 * a poll that started later still wins.
 */
export function publishGitStatsOnIdle(
  dependencies: IdleGitStatsPublicationDependencies,
  workspaceId: string
): void {
  const { gitOpsService: git, workspaceDataService, workspaceSnapshotStore } = dependencies;
  if (!git) {
    return;
  }
  const startedAt = Date.now();
  // Start inside the chain so even a synchronous failure stays off the emitter.
  void Promise.resolve()
    .then(() => workspaceDataService.findWorktreeContext(workspaceId))
    .then(async (context) => {
      if (!context?.worktreePath) {
        return;
      }
      const gitStats = await git.refreshWorkspaceGitStats(
        context.worktreePath,
        context.project.defaultBranch
      );
      // Skip after stop, and for a workspace the store no longer tracks.
      if (
        !gitStats ||
        !dependencies.isCurrent() ||
        !workspaceSnapshotStore.getByWorkspaceId(workspaceId)
      ) {
        return;
      }
      workspaceSnapshotStore.upsert(workspaceId, { gitStats }, 'event:workspace_idle', startedAt);
    })
    .catch((error) => {
      dependencies.logger.debug('Idle Git stats refresh failed', {
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
}
