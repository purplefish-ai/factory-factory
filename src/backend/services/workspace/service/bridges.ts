import type { PendingRequestSummaryInput } from '@/shared/pending-request-types';
import type { SessionRuntimeState } from '@/shared/session-runtime';

/**
 * Bridge interfaces for workspace domain cross-domain dependencies.
 * These are injected by the orchestration layer at startup.
 * The workspace domain never imports from other domains directly.
 */

/** Session capabilities needed by workspace domain */
export interface WorkspaceSessionBridge {
  getAllPendingRequests(): ReadonlyMap<string, PendingRequestSummaryInput>;
  getRuntimeSnapshot(sessionId: string): SessionRuntimeState;
}

/** Session capabilities needed by workspace query paths */
export type WorkspaceQuerySessionBridge = WorkspaceSessionBridge;

/** GitHub capabilities needed by workspace domain */
export interface WorkspaceGitHubBridge {
  checkHealth(): Promise<{ isInstalled: boolean; isAuthenticated: boolean }>;
  listReviewRequests(): Promise<Array<{ reviewDecision: string | null }>>;
}

/** PR snapshot capability needed by workspace domain */
export interface WorkspacePRSnapshotBridge {
  /** `force` is for explicit user requests; automatic refreshes must pass `false`. */
  refreshWorkspace(
    workspaceId: string,
    options: { force: boolean }
  ): Promise<{
    success: boolean;
    reason?: string;
    snapshot?: { prNumber: number; prState: string };
  }>;
}
