import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceWithProject } from '@/backend/orchestration/types';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';

const mockCleanupWorkspaceScopedCaches = vi.hoisted(() => vi.fn());

vi.mock('./workspace-children.orchestrator', () => ({
  fireLifecycleNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/backend/services/workspace', async (importOriginal) => ({
  WorkspaceStateMachineError: (
    await importOriginal<typeof import('@/backend/services/workspace')>()
  ).WorkspaceStateMachineError,
  archivedWorkspaceBlobRetentionService: {
    releaseAfterArchive: vi.fn(),
  },
  workspaceActivityService: {
    clearWorkspace: vi.fn(),
    withNotificationsSuppressed: (_workspaceId: string, operation: () => Promise<unknown>) =>
      operation(),
  },
  workspaceArchiveLeaseService: {
    findStaleIds: vi.fn(),
    isStale: vi.fn(),
    claim: vi.fn(),
    hold: vi.fn(),
    checkpointRemoval: vi.fn(),
    ownsAttempt: vi.fn(),
  },
  workspaceStateMachine: {
    isValidTransition: vi.fn(),
    startArchivingWithSourceStatus: vi.fn(),
    markArchived: vi.fn(),
    transition: vi.fn(),
  },
  worktreeLifecycleService: {
    archiveRemovalMayHaveStarted: vi.fn(),
    snapshotWorkspaceWorktree: vi.fn(),
    removeWorkspaceWorktree: vi.fn(),
  },
}));

vi.mock('@/backend/lib/worktree-process-sweep', () => ({
  sweepWorktreeProcesses: vi.fn(),
}));

vi.mock('@/backend/services/logger.service', () => import('@/backend/testing/logger'));

import { sweepWorktreeProcesses } from '@/backend/lib/worktree-process-sweep';
import {
  workspaceArchiveLeaseService,
  workspaceStateMachine,
  worktreeLifecycleService,
} from '@/backend/services/workspace';
import type { ArchiveWorkspaceDependencies } from './workspace-archive.orchestrator';
import { archiveWorkspace as archiveWorkspaceWithServices } from './workspace-archive.orchestrator';

function makeWorkspace(overrides: Partial<WorkspaceWithProject> = {}): WorkspaceWithProject {
  return unsafeCoerce<WorkspaceWithProject>({
    id: 'ws-1',
    status: 'READY',
    archiveAttemptId: null,
    archiveIncomplete: false,
    githubIssueNumber: null,
    prState: null,
    prUrl: null,
    project: {
      id: 'proj-1',
      githubOwner: 'owner',
      githubRepo: 'repo',
    },
    ...overrides,
    prs:
      overrides.prs ??
      (overrides.prUrl ? [{ id: 'pr-1', url: overrides.prUrl, state: overrides.prState }] : []),
  });
}

const defaultOptions = {};

const services = unsafeCoerce<ArchiveWorkspaceDependencies>({
  cleanupWorkspaceScopedCaches: mockCleanupWorkspaceScopedCaches,
  githubCLIService: {
    addIssueComment: vi.fn(),
  },
  runScriptService: {
    stopRunScript: vi.fn(),
    evictWorkspaceBuffers: vi.fn(),
  },
  sessionLifecycleService: {
    stopWorkspaceSessions: vi.fn(),
  },
  terminalService: {
    destroyWorkspaceTerminals: vi.fn(),
  },
});

function holdLeases() {
  vi.mocked(workspaceArchiveLeaseService.ownsAttempt).mockResolvedValue(true);
  vi.mocked(workspaceArchiveLeaseService.checkpointRemoval).mockResolvedValue(true);
  vi.mocked(workspaceArchiveLeaseService.hold).mockImplementation(() => ({
    release: vi.fn(() => Promise.resolve()),
  }));
}

describe('archive activity finalization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(workspaceStateMachine.isValidTransition).mockReturnValue(true);
    vi.mocked(workspaceStateMachine.startArchivingWithSourceStatus).mockResolvedValue(
      unsafeCoerce({
        workspace: { id: 'ws-1', status: 'ARCHIVING' },
        attemptId: 'attempt',
        previousStatus: 'READY',
      })
    );
    vi.mocked(workspaceStateMachine.markArchived).mockResolvedValue(
      unsafeCoerce({ id: 'ws-1', status: 'ARCHIVED' })
    );
    holdLeases();
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockResolvedValue(undefined);
    vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockResolvedValue(undefined);
    vi.mocked(services.sessionLifecycleService.stopWorkspaceSessions).mockResolvedValue(
      undefined as never
    );
    vi.mocked(services.runScriptService.stopRunScript).mockResolvedValue(
      unsafeCoerce({ success: true } as const)
    );
    vi.mocked(sweepWorktreeProcesses).mockResolvedValue({ status: 'unsupported' });
  });

  it('finalizes after runtimes stop and before the removal checkpoint', async () => {
    const finalizeWorkspace = vi.fn().mockResolvedValue(undefined);
    await archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
      ...services,
      activityLedger: { finalizeWorkspace },
    });

    expect(finalizeWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(services.sessionLifecycleService.stopWorkspaceSessions).toHaveBeenCalledBefore(
      finalizeWorkspace
    );
    expect(finalizeWorkspace).toHaveBeenCalledBefore(
      vi.mocked(workspaceArchiveLeaseService.checkpointRemoval)
    );
    expect(finalizeWorkspace).toHaveBeenCalledBefore(
      vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree)
    );
  });

  it('does not fail the archive when finalization fails', async () => {
    const finalizeWorkspace = vi.fn().mockRejectedValue(new Error('ledger unavailable'));
    await expect(
      archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
        ...services,
        activityLedger: { finalizeWorkspace },
      })
    ).resolves.toBeDefined();
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalled();
    expect(workspaceStateMachine.markArchived).toHaveBeenCalledWith('ws-1', 'attempt');
  });
});
