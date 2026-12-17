import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import type { WorkspaceWithProject } from '@/backend/orchestration/types';
import {
  workspaceArchiveLeaseService,
  workspaceStateMachine,
  worktreeLifecycleService,
} from '@/backend/services/workspace';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import {
  archiveWorkspace,
  type ArchiveWorkspaceDependencies,
  withArchiveExcluded,
} from './workspace-archive.orchestrator';

const persistence = vi.hoisted(() => ({
  findRawById: vi.fn<(id: string) => Promise<WorkspaceWithProject | null>>(),
  findRawByIdOrThrow: vi.fn<(id: string) => Promise<WorkspaceWithProject>>(),
  findByIdWithProject: vi.fn<(id: string) => Promise<WorkspaceWithProject | null>>(),
  transitionArchiveWithCas: vi.fn<
    (
      id: string,
      expectedStatus: WorkspaceWithProject['status'],
      expectedAttemptId: string | null,
      data: {
        status: WorkspaceWithProject['status'];
        initErrorMessage?: string | null;
        archiveAttemptId: string | null;
        archiveIncomplete?: boolean;
      }
    ) => Promise<WorkspaceWithProject | null>
  >(),
}));

vi.mock('@/backend/services/workspace/resources/workspace.accessor', () => ({
  workspaceAccessor: persistence,
}));

vi.mock('@/backend/services/workspace/resources/workspace-archived-blobs.accessor', () => ({
  workspaceArchivedBlobsAccessor: { releaseOne: vi.fn().mockResolvedValue(1) },
}));

vi.mock('./workspace-children.orchestrator', () => ({
  fireLifecycleNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/backend/services/logger.service', () => import('@/backend/testing/logger'));

describe('concurrent workspace archives', () => {
  let row: WorkspaceWithProject;
  let services: ArchiveWorkspaceDependencies;

  beforeEach(() => {
    row = unsafeCoerce<WorkspaceWithProject>({
      id: 'archive-concurrency',
      name: 'Concurrent archive',
      archiveAttemptId: null,
      archiveIncomplete: false,
      status: 'READY',
      updatedAt: new Date(),
      githubIssueNumber: null,
      prs: [],
      project: { id: 'project' },
    });
    persistence.findRawById.mockImplementation(async () => row);
    persistence.findRawByIdOrThrow.mockImplementation(async () => row);
    persistence.findByIdWithProject.mockImplementation(async () => row);
    persistence.transitionArchiveWithCas.mockImplementation(
      (_id, expectedStatus, attemptId, data) => {
        if (row.status !== expectedStatus || row.archiveAttemptId !== attemptId) {
          return Promise.resolve(null);
        }
        // Like Prisma's @updatedAt, every write moves the row's lease.
        row = { ...row, ...data, updatedAt: new Date(row.updatedAt.getTime() + 1000) };
        return Promise.resolve(row);
      }
    );
    // The accessor's compare-and-swap on `updatedAt`, against the shared row.
    vi.spyOn(workspaceArchiveLeaseService, 'claim').mockImplementation(
      (_id, observed, expectedAttemptId, archiveIncomplete) => {
        if (
          row.status !== 'ARCHIVING' ||
          row.archiveAttemptId !== expectedAttemptId ||
          row.updatedAt.getTime() !== observed.getTime()
        ) {
          return Promise.resolve(null);
        }
        const attemptId = crypto.randomUUID();
        row = {
          ...row,
          archiveAttemptId: attemptId,
          archiveIncomplete,
          updatedAt: new Date(observed.getTime() + 1),
        };
        return Promise.resolve({ attemptId, archiveIncomplete, updatedAt: row.updatedAt });
      }
    );
    vi.spyOn(workspaceArchiveLeaseService, 'ownsAttempt').mockImplementation((_id, attemptId) =>
      Promise.resolve(row.status === 'ARCHIVING' && row.archiveAttemptId === attemptId)
    );
    vi.spyOn(workspaceArchiveLeaseService, 'checkpointRemoval').mockImplementation(
      (_id, attemptId) => {
        if (row.status !== 'ARCHIVING' || row.archiveAttemptId !== attemptId) {
          return Promise.resolve(false);
        }
        row = { ...row, archiveIncomplete: true };
        return Promise.resolve(true);
      }
    );
    vi.spyOn(workspaceArchiveLeaseService, 'hold').mockReturnValue({
      release: () => Promise.resolve(),
    });
    vi.spyOn(worktreeLifecycleService, 'snapshotWorkspaceWorktree').mockResolvedValue(undefined);
    vi.spyOn(worktreeLifecycleService, 'removeWorkspaceWorktree').mockResolvedValue(undefined);
    services = {
      cleanupWorkspaceScopedCaches: vi.fn(),
      githubCLIService: { addIssueComment: vi.fn() },
      runScriptService: {
        stopRunScript: vi.fn().mockResolvedValue({ success: true }),
        evictWorkspaceBuffers: vi.fn(),
      },
      sessionLifecycleService: { stopWorkspaceSessions: vi.fn().mockResolvedValue(undefined) },
      terminalService: { destroyWorkspaceTerminals: vi.fn() },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('joins pending cleanup for both fresh and stale duplicate requests', async () => {
    const enteredCleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockImplementation(async () => {
      enteredCleanup.resolve();
      await finishCleanup.promise;
    });
    const initialRow = row;
    const first = archiveWorkspace(initialRow, {}, services);
    await enteredCleanup.promise;
    const duplicate = archiveWorkspace(row, {}, services);
    const staleDuplicate = archiveWorkspace(initialRow, {}, services);
    const results = Promise.all([first, duplicate, staleDuplicate]);
    let settled = false;
    void duplicate.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
    } finally {
      finishCleanup.resolve();
    }
    expect(await results).toEqual([
      expect.objectContaining({ status: 'ARCHIVED' }),
      expect.objectContaining({ status: 'ARCHIVED' }),
      expect.objectContaining({ status: 'ARCHIVED' }),
    ]);
    expect(services.cleanupWorkspaceScopedCaches).toHaveBeenCalledTimes(1);
  });

  it('skips the Git snapshot when runtime cleanup outlasts ownership', async () => {
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.mocked(services.sessionLifecycleService.stopWorkspaceSessions).mockImplementationOnce(
      async () => {
        paused.resolve();
        await resume.promise;
      }
    );
    const first = archiveWorkspace(row, {}, services);
    await paused.promise;
    const successor = await workspaceArchiveLeaseService.claim(
      row.id,
      row.updatedAt,
      row.archiveAttemptId,
      false
    );
    if (!successor) {
      throw new Error('Expected takeover');
    }
    await workspaceArchiveLeaseService.checkpointRemoval(row.id, successor.attemptId);
    resume.resolve();
    await expect(first).rejects.toThrow('lost ownership');
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
    expect(worktreeLifecycleService.removeWorkspaceWorktree).not.toHaveBeenCalled();
    expect(services.cleanupWorkspaceScopedCaches).not.toHaveBeenCalled();
    expect(row).toMatchObject({
      status: 'ARCHIVING',
      archiveAttemptId: successor.attemptId,
      archiveIncomplete: true,
    });
  });

  it.each(['snapshot', 'removal'] as const)(
    'fences an archive paused during %s after another process takes over',
    async (phase) => {
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const operation =
        phase === 'snapshot'
          ? worktreeLifecycleService.snapshotWorkspaceWorktree
          : worktreeLifecycleService.removeWorkspaceWorktree;
      vi.mocked(operation).mockImplementationOnce(async () => {
        paused.resolve();
        await resume.promise;
      });
      const first = archiveWorkspace(row, {}, services);
      await paused.promise;
      const claimed = await workspaceArchiveLeaseService.claim(
        row.id,
        row.updatedAt,
        row.archiveAttemptId,
        row.archiveIncomplete
      );
      expect(claimed).not.toBeNull();
      resume.resolve();
      await expect(first).rejects.toThrow(/lost ownership/);
      expect(row).toMatchObject({ status: 'ARCHIVING', archiveAttemptId: claimed?.attemptId });
      expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(
        phase === 'snapshot' ? 0 : 1
      );
      expect(services.cleanupWorkspaceScopedCaches).not.toHaveBeenCalled();
      expect(services.runScriptService.evictWorkspaceBuffers).not.toHaveBeenCalled();
      expect(services.githubCLIService.addIssueComment).not.toHaveBeenCalled();
    }
  );

  it('shares a real cleanup failure and allows a later retry after rollback', async () => {
    const enteredCleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    const error = new Error('Worktree cleanup failed');
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockImplementationOnce(
      async () => {
        enteredCleanup.resolve();
        await finishCleanup.promise;
        throw error;
      }
    );
    const first = archiveWorkspace(row, {}, services);
    await enteredCleanup.promise;
    const duplicate = archiveWorkspace(row, { removeGitIndexLock: true }, services);
    const results = Promise.allSettled([first, duplicate]);
    finishCleanup.resolve();
    expect(await results).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    expect(row.status).toBe('READY');
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(2);
  });

  it('retries an ARCHIVING snapshot after its previous owner failed and rolled back', async () => {
    let archivingSnapshot = row;
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockImplementationOnce(() => {
      archivingSnapshot = row;
      return Promise.reject(new Error('Worktree cleanup failed'));
    });
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow('Worktree cleanup failed');
    expect(archivingSnapshot.status).toBe('ARCHIVING');
    expect(row.status).toBe('READY');

    await expect(archiveWorkspace(archivingSnapshot, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(2);
  });

  it('serializes explicit lock removal after an in-flight archive hits an index lock', async () => {
    const enteredCleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    const error = new ApplicationError('CONFLICT', 'Git index is locked', {
      kind: 'GIT_INDEX_LOCKED',
    });
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockImplementationOnce(
      async () => {
        enteredCleanup.resolve();
        await finishCleanup.promise;
        throw error;
      }
    );
    const first = archiveWorkspace(row, {}, services);
    await enteredCleanup.promise;
    const recovery = archiveWorkspace(row, { removeGitIndexLock: true }, services);
    const results = Promise.allSettled([first, recovery]);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
    } finally {
      finishCleanup.resolve();
    }
    expect(await results).toEqual([
      { status: 'rejected', reason: error },
      { status: 'fulfilled', value: expect.objectContaining({ status: 'ARCHIVED' }) },
    ]);
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(2);
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: row.id }),
      { removeGitIndexLock: true }
    );
  });

  it.each(['current', 'stale'] as const)(
    'resumes cleanup from a %s snapshot when a previous failure could not roll back',
    async (snapshot) => {
      const initialRow = row;
      const error = new Error('Worktree cleanup failed');
      vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockRejectedValueOnce(error);
      vi.spyOn(workspaceStateMachine, 'transition').mockRejectedValueOnce(
        new Error('Database unavailable')
      );
      await expect(archiveWorkspace(row, {}, services)).rejects.toBe(error);
      expect(row.status).toBe('ARCHIVING');

      await expect(
        archiveWorkspace(snapshot === 'stale' ? initialRow : row, {}, services)
      ).resolves.toMatchObject({
        status: 'ARCHIVED',
      });
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(2);
    }
  );

  it('moves forward after a removal failure, and the retry never snapshots again', async () => {
    vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockRejectedValueOnce(
      new Error('git worktree remove timed out')
    );
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow(
      'git worktree remove timed out'
    );
    expect(row).toMatchObject({
      status: 'FAILED',
      initErrorMessage:
        'Archive incomplete: git worktree remove timed out. Archive again to finish.',
    });

    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(2);
  });

  it('reads the flag after the transition, so a stale READY request never snapshots', async () => {
    const staleReadyRow = row;
    vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockRejectedValueOnce(
      new Error('git worktree remove timed out')
    );
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow('timed out');
    expect(row.status).toBe('FAILED');

    await expect(archiveWorkspace(staleReadyRow, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(2);
  });

  it.each(['current', 'stale'] as const)(
    'resumes past the snapshot from a %s request when FAILED could not be written',
    async (snapshot) => {
      const initialRow = row;
      const error = new Error('git worktree remove timed out');
      vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockRejectedValueOnce(error);
      vi.spyOn(workspaceStateMachine, 'transition').mockRejectedValueOnce(
        new Error('Database unavailable')
      );
      await expect(archiveWorkspace(row, {}, services)).rejects.toBe(error);
      expect(row.status).toBe('ARCHIVING');

      await expect(
        archiveWorkspace(snapshot === 'stale' ? initialRow : row, {}, services)
      ).resolves.toMatchObject({ status: 'ARCHIVED' });
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
      expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(2);
    }
  );

  it('acknowledges a fresh ARCHIVING row that another process may still be archiving', async () => {
    row = { ...row, status: 'ARCHIVING', updatedAt: new Date() };
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVING',
    });
    expect(workspaceArchiveLeaseService.claim).not.toHaveBeenCalled();
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
    expect(persistence.transitionArchiveWithCas).not.toHaveBeenCalled();
  });

  it('claims and takes over a stale ARCHIVING row that no local archive owns', async () => {
    const leaseWrittenAt = new Date(Date.now() - 10 * 60_000);
    row = { ...row, status: 'ARCHIVING', updatedAt: leaseWrittenAt };
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(workspaceArchiveLeaseService.claim).toHaveBeenCalledExactlyOnceWith(
      row.id,
      leaseWrittenAt,
      null,
      false
    );
    // Only ARCHIVING -> ARCHIVED; the row is resumed, not started again.
    expect(persistence.transitionArchiveWithCas).toHaveBeenCalledExactlyOnceWith(
      row.id,
      'ARCHIVING',
      expect.any(String),
      expect.objectContaining({ status: 'ARCHIVED' })
    );
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['marked retry without ref', true, false],
    ['unmarked with ref', false, true],
    ['unmarked without ref', false, false],
  ] as const)(
    'preserves the legacy snapshot rule for %s across a second crash at claim',
    async (_case, archiveIncomplete, hasRef) => {
      row = { ...row, status: 'ARCHIVING', updatedAt: new Date(0), archiveIncomplete };
      const inspect = vi
        .spyOn(worktreeLifecycleService, 'archiveRemovalMayHaveStarted')
        .mockResolvedValue(archiveIncomplete || hasRef);
      const claim = vi.mocked(workspaceArchiveLeaseService.claim).getMockImplementation()!;
      vi.mocked(workspaceArchiveLeaseService.claim).mockImplementationOnce(async (...args) => {
        expect(await claim(...args)).not.toBeNull();
        throw new Error('crash after claim');
      });
      await expect(archiveWorkspace(row, {}, services)).rejects.toThrow('crash after claim');
      expect(row.archiveIncomplete).toBe(archiveIncomplete || hasRef);
      expect(row.archiveAttemptId).toEqual(expect.any(String));
      row = { ...row, updatedAt: new Date(0) };
      await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
        status: 'ARCHIVED',
        archiveAttemptId: null,
        archiveIncomplete: false,
      });
      expect(inspect).toHaveBeenCalledOnce();
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(
        archiveIncomplete || hasRef ? 0 : 1
      );
    }
  );

  it('leaves a stale row to whichever of two processes wins the claim', async () => {
    const leaseWrittenAt = new Date(Date.now() - 10 * 60_000);
    row = { ...row, status: 'ARCHIVING', updatedAt: leaseWrittenAt };
    // Another process read the same row and claimed it first.
    await expect(
      workspaceArchiveLeaseService.claim(row.id, leaseWrittenAt, null, false)
    ).resolves.toEqual(expect.objectContaining({ attemptId: expect.any(String) }));
    // This process's request read the row before that claim landed.
    persistence.findByIdWithProject.mockResolvedValueOnce({ ...row, updatedAt: leaseWrittenAt });

    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVING',
    });
    expect(workspaceArchiveLeaseService.claim).toHaveBeenCalledTimes(2);
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
    expect(services.sessionLifecycleService.stopWorkspaceSessions).not.toHaveBeenCalled();
  });

  it('never takes over a stale row a delete is handling', async () => {
    row = { ...row, status: 'ARCHIVING', updatedAt: new Date(0) };
    const release = Promise.withResolvers<void>();
    const excluded = withArchiveExcluded(row.id, () => release.promise);
    await expect(archiveWorkspace(row, {}, services)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(workspaceArchiveLeaseService.claim).not.toHaveBeenCalled();
    release.resolve();
    await excluded;
  });

  it('fails a taken-over row forward, since its previous status is unknown', async () => {
    row = { ...row, status: 'ARCHIVING', updatedAt: new Date(0) };
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockRejectedValueOnce(
      new Error('snapshot failed')
    );
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow('snapshot failed');
    expect(row).toMatchObject({
      status: 'FAILED',
      initErrorMessage: 'Archive recovery failed after restart: snapshot failed',
    });
  });

  it('acknowledges a fresh ARCHIVING row after this process lost track of its interrupted archive', async () => {
    const error = new Error('git worktree remove timed out');
    vi.mocked(worktreeLifecycleService.removeWorkspaceWorktree).mockRejectedValueOnce(error);
    vi.spyOn(workspaceStateMachine, 'transition').mockRejectedValueOnce(
      new Error('Database unavailable')
    );
    await expect(archiveWorkspace(row, {}, services)).rejects.toBe(error);
    // Another process claimed the row since.
    row = { ...row, archiveAttemptId: 'other', updatedAt: new Date() };

    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVING',
    });
    expect(workspaceArchiveLeaseService.claim).not.toHaveBeenCalled();
    expect(worktreeLifecycleService.removeWorkspaceWorktree).toHaveBeenCalledTimes(1);
  });

  it('retries a transition lost to an archive that rolled back', async () => {
    persistence.transitionArchiveWithCas.mockImplementationOnce(() => {
      row = { ...row, status: 'FAILED' };
      return Promise.resolve(null);
    });
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(1);
  });

  it('stops retrying when another owner keeps winning the transition', async () => {
    persistence.transitionArchiveWithCas.mockResolvedValue(null);
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow(
      'status changed by another process'
    );
    expect(persistence.transitionArchiveWithCas).toHaveBeenCalledTimes(2);
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it.each(['ARCHIVING', 'ARCHIVED'] as const)(
    'quietly accepts an already %s workspace',
    async (status) => {
      row = { ...row, status };
      await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({ status });
      expect(persistence.transitionArchiveWithCas).not.toHaveBeenCalled();
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
      expect(services.sessionLifecycleService.stopWorkspaceSessions).not.toHaveBeenCalled();
    }
  );

  it.each(['ARCHIVING', 'ARCHIVED'] as const)(
    'accepts a stale READY request after the row becomes %s',
    async (status) => {
      const initialRow = row;
      row = { ...row, status };
      await expect(archiveWorkspace(initialRow, {}, services)).resolves.toMatchObject({ status });
      expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
    }
  );

  it('accepts an archive completed by another owner during the conditional transition', async () => {
    persistence.transitionArchiveWithCas.mockImplementationOnce(() => {
      row = { ...row, status: 'ARCHIVED' };
      return Promise.resolve(null);
    });
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it('preserves a transition conflict unrelated to archiving', async () => {
    persistence.transitionArchiveWithCas.mockImplementationOnce(() => {
      row = { ...row, status: 'PROVISIONING' };
      return Promise.resolve(null);
    });
    await expect(archiveWorkspace(row, {}, services)).rejects.toThrow(
      'status changed by another process'
    );
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it('preserves unexpected failures starting an archive', async () => {
    const error = new Error('Database unavailable');
    vi.spyOn(workspaceStateMachine, 'startArchivingWithSourceStatus').mockRejectedValueOnce(error);
    await expect(archiveWorkspace(row, {}, services)).rejects.toBe(error);
  });

  it.each([
    ['succeeds', undefined],
    ['fails', new Error('Worktree cleanup failed')],
  ])('runs an excluded operation only once the in-flight archive %s', async (_outcome, failure) => {
    await expect(withArchiveExcluded(row.id, async () => 'idle')).resolves.toBe('idle');
    const enteredCleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree).mockImplementationOnce(
      async () => {
        enteredCleanup.resolve();
        await finishCleanup.promise;
        if (failure) {
          throw failure;
        }
      }
    );
    const archive = archiveWorkspace(row, {}, services).catch((error: unknown) => error);
    await enteredCleanup.promise;
    const operation = vi.fn(async () => 'deleted');
    const excluded = withArchiveExcluded(row.id, operation);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(operation).not.toHaveBeenCalled();
    finishCleanup.resolve();
    await expect(excluded).resolves.toBe('deleted');
    expect(await archive).toEqual(failure ?? expect.objectContaining({ status: 'ARCHIVED' }));
  });

  it('refuses an archive that starts while an excluded operation runs', async () => {
    const release = Promise.withResolvers<void>();
    const excluded = withArchiveExcluded(row.id, () => release.promise);
    await expect(archiveWorkspace(row, {}, services)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Workspace is being deleted',
    });
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).not.toHaveBeenCalled();
    release.resolve();
    await excluded;
    await expect(archiveWorkspace(row, {}, services)).resolves.toMatchObject({
      status: 'ARCHIVED',
    });
  });

  it('never runs an excluded operation alongside a joined lock-recovery retry', async () => {
    const enteredCleanup = Promise.withResolvers<void>();
    const finishCleanup = Promise.withResolvers<void>();
    let cleaning = 0;
    vi.mocked(worktreeLifecycleService.snapshotWorkspaceWorktree)
      .mockImplementationOnce(async () => {
        cleaning++;
        enteredCleanup.resolve();
        await finishCleanup.promise;
        cleaning--;
        throw new ApplicationError('CONFLICT', 'Index locked', { kind: 'GIT_INDEX_LOCKED' });
      })
      .mockImplementationOnce(async () => {
        cleaning++;
        await new Promise<void>((resolve) => setImmediate(resolve));
        cleaning--;
      });
    const owner = archiveWorkspace(row, {}, services).catch((error: unknown) => error);
    await enteredCleanup.promise;
    const recovery = archiveWorkspace(row, { removeGitIndexLock: true }, services).catch(
      (error: unknown) => error
    );
    const seen: number[] = [];
    const excluded = withArchiveExcluded(row.id, async () => {
      seen.push(cleaning);
      await new Promise<void>((resolve) => setImmediate(resolve));
      seen.push(cleaning);
    });

    finishCleanup.resolve();
    await excluded;
    await Promise.all([owner, recovery]);
    expect(seen).toEqual([0, 0]);
    // The retry ran first, so the exclusion waited for it rather than refusing it.
    expect(worktreeLifecycleService.snapshotWorkspaceWorktree).toHaveBeenCalledTimes(2);
  });
});
