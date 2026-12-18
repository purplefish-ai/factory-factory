import type { WorkspaceProviderSelection, WorkspaceStatus } from '@/shared/core';
import type { Prisma } from '@prisma-gen/client';

export type WorkspaceDeletionCapture = (
  tx: Prisma.TransactionClient,
  snapshot: {
    workspaceId: string;
    projectId: string;
    originRunId: string | null;
    /** Identity for the activity ledger, which keeps it after the rows go. */
    name: string;
    projectName: string;
    creationSource: string;
    createdAt: Date;
    prs: { url: string; number: number | null; state: string }[];
  }
) => Promise<void>;

export interface PRDiscoveryClaim {
  githubOwner: string;
  githubRepo: string;
  branchName: string;
  checkedAt: Date;
  retryCount: number;
  nextCheckAt: Date;
}

export interface WorkspaceProviderSelectionSnapshot {
  id: string;
  defaultSessionProvider: WorkspaceProviderSelection;
}

export interface WorkspaceFixerContext extends WorkspaceProviderSelectionSnapshot {
  worktreePath: string | null;
}

export interface WorkspaceStatusSnapshot {
  status: WorkspaceStatus;
  prUrl: string | null;
  prNumber: number | null;
  initCompletedAt: Date | null;
}

export interface WorkspacePRContext {
  branchName: string | null;
  prUrl: string | null;
}

export interface WorkspacePRIdentity {
  workspaceId: string;
  prId: string;
}
