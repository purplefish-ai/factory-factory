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

  const ledger = () => ({
    snapshotWorkspace: vi.fn().mockResolvedValue(undefined),
    finalizeWorkspace: vi.fn().mockResolvedValue(undefined),
  });

  it('snapshots before the removal checkpoint and finalizes only after ARCHIVED commits', async () => {
    const activityLedger = ledger();
    let commit!: () => void;
    vi.mocked(workspaceStateMachine.markArchived).mockReturnValueOnce(
      new Promise((resolve) => {
        commit = () => resolve(unsafeCoerce({ id: 'ws-1', status: 'ARCHIVED' }));
      })
    );
    const archiving = archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
      ...services,
      activityLedger,
    });
    await vi.waitFor(() => expect(workspaceStateMachine.markArchived).toHaveBeenCalled());
    // The commit is still pending: nothing may say the workspace is archived yet.
    expect(activityLedger.finalizeWorkspace).not.toHaveBeenCalled();
    commit();
    await archiving;

    const { snapshotWorkspace, finalizeWorkspace } = activityLedger;
    expect(snapshotWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(finalizeWorkspace).toHaveBeenCalledExactlyOnceWith('ws-1');
    expect(services.sessionLifecycleService.stopWorkspaceSessions).toHaveBeenCalledBefore(
      snapshotWorkspace
    );
    expect(snapshotWorkspace).toHaveBeenCalledBefore(
      vi.mocked(workspaceArchiveLeaseService.checkpointRemoval)
    );
    expect(snapshotWorkspace).toHaveBeenCalledBefore(
      vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree)
    );
    expect(vi.mocked(workspaceStateMachine.markArchived)).toHaveBeenCalledBefore(finalizeWorkspace);
  });

  it('never marks a workspace archived when the archive fails after the snapshot', async () => {
    const activityLedger = ledger();
    vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockRejectedValueOnce(
      new Error('worktree busy')
    );
    await expect(
      archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
        ...services,
        activityLedger,
      })
    ).rejects.toThrow();
    expect(activityLedger.snapshotWorkspace).toHaveBeenCalledOnce();
    expect(activityLedger.finalizeWorkspace).not.toHaveBeenCalled();
    expect(workspaceStateMachine.markArchived).not.toHaveBeenCalled();

    // The retry succeeds and only now records the archive.
    await archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
      ...services,
      activityLedger,
    });
    expect(activityLedger.snapshotWorkspace).toHaveBeenCalledTimes(2);
    expect(activityLedger.finalizeWorkspace).toHaveBeenCalledOnce();
  });

  it('does not fail the archive when either ledger write fails', async () => {
    const activityLedger = {
      snapshotWorkspace: vi.fn().mockRejectedValue(new Error('ledger unavailable')),
      finalizeWorkspace: vi.fn().mockRejectedValue(new Error('ledger unavailable')),
    };
    await expect(
      archiveWorkspaceWithServices(makeWorkspace(), defaultOptions, {
        ...services,
        activityLedger,
      })
    ).resolves.toBeDefined();
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalled();
    expect(workspaceStateMachine.markArchived).toHaveBeenCalledWith('ws-1', 'attempt');
  });
});
