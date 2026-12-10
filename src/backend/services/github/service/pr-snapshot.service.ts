import { EventEmitter } from 'node:events';
import { toError } from '@/backend/lib/error-utils';
import { GitHubConnectivityError } from '@/backend/lib/github-cli-error';
import { createLogger } from '@/backend/services/logger.service';
import type { CIStatus, PRState } from '@/shared/core';
import type { GitHubPRDiscoveryClaim, GitHubWorkspaceBridge } from './bridges';
import { prFetchCoordinator } from './pr-fetch-coordinator';

const logger = createLogger('pr-snapshot');

type SnapshotData = {
  prNumber: number;
  prState: PRState;
  prReviewState: string | null;
  prCiStatus: CIStatus;
};

type ObservePR = (
  target: { workspaceId: string; prId: string },
  options?: { force?: boolean }
) => Promise<{ applied: boolean; fetched: boolean }>;

/** `force` bypasses every automatic-refresh throttle; reserve it for explicit requests. */
export type RefreshOptions = { force: boolean; isCurrent?: () => boolean };

export type PRSnapshotRefreshResult =
  | { success: true; snapshot: SnapshotData }
  | {
      success: false;
      reason: 'workspace_not_found' | 'no_pr_url' | 'fetch_failed' | 'stale_observation' | 'error';
    };

export type AttachAndRefreshResult = (
  | PRSnapshotRefreshResult
  | { success: false; reason: 'claim_stale' }
) & { prId?: string };

export type ToolDiscoveredPRResult =
  | { outcome: 'attached' | 'already_linked'; prId: string; syncStatus: 'synced' | 'pending' }
  | { outcome: 'detached'; prId: string }
  | { outcome: 'workspace_unavailable' };

export const PR_SNAPSHOT_UPDATED = 'pr_snapshot_updated' as const;
export const PR_URL_ATTACHED = 'pr_url_attached' as const;
export const PR_DETACHED = 'pr_detached' as const;

export interface PRSnapshotUpdatedEvent {
  prId: string;
  workspaceId: string;
  prUrl?: string | null;
  prNumber: number;
  prState: string;
  previousPrState?: string;
  prCiStatus: string;
  prReviewState: string | null;
  /** The PR write may have reset dispatch ownership; consumers must re-read it. */
  ratchetDispatchChanged?: true;
  /** The accepted observation transaction inserted actionable PR events. */
  prEventsCreated?: true;
}

export interface PRUrlAttachedEvent {
  prId: string;
  workspaceId: string;
  prUrl: string;
}

class PRSnapshotService extends EventEmitter {
  private workspaceBridge: GitHubWorkspaceBridge | null = null;
  private observe: ObservePR = () => {
    throw new Error('PRSnapshotService not configured: observer missing. Call configure() first.');
  };
  configure(bridges: { workspace: GitHubWorkspaceBridge; observe: ObservePR }): void {
    this.workspaceBridge = bridges.workspace;
    this.observe = bridges.observe;
  }
  private get workspace(): GitHubWorkspaceBridge {
    if (!this.workspaceBridge) {
      throw new Error(
        'PRSnapshotService not configured: workspace bridge missing. Call configure() first.'
      );
    }
    return this.workspaceBridge;
  }
  async attachAndRefreshPR(workspaceId: string, prUrl: string): Promise<AttachAndRefreshResult> {
    try {
      if (!(await this.workspace.findPRContext(workspaceId))) {
        return { success: false, reason: 'workspace_not_found' };
      }
      const attached = await this.workspace.attachPR(workspaceId, prUrl);
      if (attached.created || attached.reattached) {
        this.emit(PR_URL_ATTACHED, {
          workspaceId,
          prId: attached.prId,
          prUrl,
        } satisfies PRUrlAttachedEvent);
      }
      return {
        ...(await this.refreshPR({ workspaceId, prId: attached.prId })),
        prId: attached.prId,
      };
    } catch (error) {
      logger.error('Failed to attach PR', toError(error), { workspaceId, prUrl });
      return { success: false, reason: 'error' };
    }
  }
  async attachToolDiscoveredPRAndRefresh(
    workspaceId: string,
    workingDir: string,
    prUrl: string,
    isCurrent?: () => boolean
  ): Promise<ToolDiscoveredPRResult> {
    const attachment = await this.workspace.attachToolDiscoveredPR(
      workspaceId,
      workingDir,
      prUrl,
      isCurrent
    );
    if (attachment.outcome === 'already_linked') {
      return {
        outcome: attachment.outcome,
        prId: attachment.prId,
        syncStatus: attachment.syncedAt ? 'synced' : 'pending',
      };
    }
    if (attachment.outcome !== 'attached') {
      return attachment;
    }
    const { prId } = attachment;
    this.emit(PR_URL_ATTACHED, { workspaceId, prId, prUrl } satisfies PRUrlAttachedEvent);
    const result = await this.refreshPR({ workspaceId, prId }, { force: true, isCurrent });
    return { outcome: 'attached', prId, syncStatus: result.success ? 'synced' : 'pending' };
  }
  async detachPR(target: { workspaceId: string; prId: string }) {
    const removed = await this.workspace.detachPR(target);
    if (removed.removed) {
      this.emit(PR_DETACHED, target);
    }
    return removed;
  }
  /**
   * Refresh one PR. Forced refreshes (the default) always read GitHub; they are
   * for explicit user requests and new attachments. Automatic refreshes reuse
   * recent observations, skip terminal PRs under the background polling policy,
   * and defer to the shared fetch coordinator.
   */
  async refreshPR(
    target: { workspaceId: string; prId: string },
    options: RefreshOptions = { force: true }
  ): Promise<PRSnapshotRefreshResult> {
    try {
      if (options.isCurrent?.() === false) {
        return { success: false, reason: 'stale_observation' };
      }
      const pr = await this.workspace.findPR(target);
      if (!pr) {
        return { success: false, reason: 'no_pr_url' };
      }
      if (options.isCurrent?.() === false || !(await this.observeForRefresh(target, options))) {
        return { success: false, reason: 'stale_observation' };
      }
      const current = await this.workspace.findPR(target);
      if (options.isCurrent?.() === false) {
        return { success: false, reason: 'stale_observation' };
      }
      if (!current?.number) {
        return { success: false, reason: 'no_pr_url' };
      }
      return {
        success: true,
        snapshot: {
          prNumber: current.number,
          prState: current.state,
          prCiStatus: current.ciStatus,
          prReviewState: current.reviewState,
        },
      };
    } catch (error) {
      if (error instanceof GitHubConnectivityError) {
        logger.warn('PR refresh temporarily unable to reach GitHub; will retry', {
          ...target,
          error: toError(error).message,
        });
        return { success: false, reason: 'fetch_failed' };
      }
      logger.error('Failed to refresh PR', toError(error), target);
      return { success: false, reason: 'error' };
    }
  }
  /**
   * Refresh every attached PR in a workspace. Callers must choose: `force: true`
   * only for explicit user requests, `force: false` for automatic triggers such
   * as idle transitions and page-load sweeps.
   */
  async refreshWorkspace(
    workspaceId: string,
    options: RefreshOptions
  ): Promise<PRSnapshotRefreshResult> {
    try {
      if (!(await this.workspace.findPRContext(workspaceId))) {
        return { success: false, reason: 'workspace_not_found' };
      }
      const prs = await this.workspace.listPRs(workspaceId);
      if (!prs.length) {
        return { success: false, reason: 'no_pr_url' };
      }
      let result: PRSnapshotRefreshResult = { success: false, reason: 'no_pr_url' };
      let failed: PRSnapshotRefreshResult | undefined;
      for (const pr of prs) {
        result = await this.refreshPR({ workspaceId, prId: pr.id }, options);
        if (!result.success) {
          failed = result;
        }
      }
      return failed ?? result;
    } catch (error) {
      logger.error('Failed to refresh workspace PRs', toError(error), { workspaceId });
      return { success: false, reason: 'error' };
    }
  }
  private async observeForRefresh(
    target: { workspaceId: string; prId: string },
    options: RefreshOptions
  ): Promise<boolean> {
    if (options.force) {
      return (await this.observe(target, { force: true })).applied;
    }
    const outcome = await prFetchCoordinator.coordinate(target, () => this.observe(target), {
      // Unforced observations can succeed by reusing committed facts.
      countsAsFetched: ({ applied, fetched }) => applied && fetched,
    });
    // Another background fetch for this PR is running or just finished; the
    // committed facts are as fresh as the shared polling budget allows.
    return outcome.status === 'skipped' || outcome.value.applied;
  }
  async attachDiscoveredPRAndRefresh(
    workspaceId: string,
    prUrl: string,
    claim: GitHubPRDiscoveryClaim
  ): Promise<AttachAndRefreshResult> {
    try {
      const ids = await this.workspace.attachDiscoveredPRsIfClaimMatches(workspaceId, claim, [
        prUrl,
      ]);
      const prId = ids[0];
      if (!prId) {
        return { success: false, reason: 'claim_stale' };
      }
      this.emit(PR_URL_ATTACHED, { workspaceId, prId, prUrl } satisfies PRUrlAttachedEvent);
      return { ...(await this.refreshPR({ workspaceId, prId })), prId };
    } catch (error) {
      logger.error('Failed to attach discovered PR', toError(error), { workspaceId, prUrl });
      return { success: false, reason: 'error' };
    }
  }
  async attachDiscoveredPRsAndRefresh(
    workspaceId: string,
    urls: string[],
    claim: GitHubPRDiscoveryClaim
  ): Promise<number> {
    const ids = await this.workspace.attachDiscoveredPRsIfClaimMatches(workspaceId, claim, urls);
    for (const prId of ids) {
      const pr = await this.workspace.findPR({ workspaceId, prId });
      if (!pr) {
        continue;
      }
      this.emit(PR_URL_ATTACHED, { workspaceId, prId, prUrl: pr.url } satisfies PRUrlAttachedEvent);
      await this.refreshPR({ workspaceId, prId });
    }
    return ids.length;
  }
}

export const prSnapshotService = new PRSnapshotService();
