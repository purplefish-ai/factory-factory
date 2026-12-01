import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accessor = vi.hoisted(() => ({
  claimArchiving: vi.fn(),
  findStaleArchivingIds: vi.fn(),
  renewArchiving: vi.fn<(id: string, attemptId: string, renewedAt: Date) => Promise<boolean>>(),
}));

vi.mock('@/backend/services/workspace/resources/workspace-archive-recovery.accessor', () => ({
  workspaceArchiveRecoveryAccessor: accessor,
}));
vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  ARCHIVE_LEASE_RENEW_MS,
  ARCHIVE_LEASE_STALE_MS,
  workspaceArchiveLeaseService,
} from './archive-lease.service';

const now = new Date('2026-11-25T12:00:00Z');

describe('workspaceArchiveLeaseService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    accessor.claimArchiving.mockImplementation(
      async (_id, _expected, _previous, archiveIncomplete, updatedAt) => ({
        attemptId: 'attempt',
        updatedAt,
        archiveIncomplete,
      })
    );
    accessor.renewArchiving.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps a lease renewed within the threshold fresh, and an older one stale', () => {
    const leaseAge = (ms: number) =>
      workspaceArchiveLeaseService.isStale(new Date(now.getTime() - ms));
    expect(leaseAge(ARCHIVE_LEASE_STALE_MS - 1)).toBe(false);
    expect(leaseAge(ARCHIVE_LEASE_STALE_MS)).toBe(true);
    // A live archive renews several times within the threshold.
    expect(ARCHIVE_LEASE_STALE_MS / ARCHIVE_LEASE_RENEW_MS).toBeGreaterThanOrEqual(4);
  });

  it('lists the oldest rows written at or before the threshold', async () => {
    accessor.findStaleArchivingIds.mockResolvedValue([]);
    await workspaceArchiveLeaseService.findStaleIds(7);
    expect(accessor.findStaleArchivingIds).toHaveBeenCalledWith(
      new Date(now.getTime() - ARCHIVE_LEASE_STALE_MS),
      7
    );
  });

  it('claims with a compare-and-swap that always moves the stamp forward', async () => {
    const future = new Date(now.getTime() + 5000);
    const stamp = await workspaceArchiveLeaseService.claim('ws', future, null, true);
    expect(stamp?.updatedAt.getTime()).toBe(future.getTime() + 1);
    expect(accessor.claimArchiving).toHaveBeenCalledWith(
      'ws',
      future,
      null,
      true,
      stamp?.updatedAt
    );

    const old = new Date(0);
    expect(await workspaceArchiveLeaseService.claim('ws', old, null, false)).toMatchObject({
      updatedAt: now,
    });
  });

  it('returns no stamp when another claimer moved the row first', async () => {
    accessor.claimArchiving.mockResolvedValueOnce(null);
    await expect(
      workspaceArchiveLeaseService.claim('ws', new Date(0), 'previous', false)
    ).resolves.toBeNull();
  });

  it('renews while held and stops once released', async () => {
    const lease = workspaceArchiveLeaseService.hold('ws', 'attempt');
    expect(accessor.renewArchiving).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(ARCHIVE_LEASE_RENEW_MS);
    expect(accessor.renewArchiving).toHaveBeenCalledExactlyOnceWith(
      'ws',
      'attempt',
      new Date(now.getTime() + ARCHIVE_LEASE_RENEW_MS)
    );

    await vi.advanceTimersByTimeAsync(ARCHIVE_LEASE_RENEW_MS);
    expect(accessor.renewArchiving).toHaveBeenCalledTimes(2);

    await lease.release();
    await vi.advanceTimersByTimeAsync(5 * ARCHIVE_LEASE_RENEW_MS);
    expect(accessor.renewArchiving).toHaveBeenCalledTimes(2);
  });

  it('waits for a renewal in flight on release and never overlaps renewals', async () => {
    let finishRenewal!: (renewed: boolean) => void;
    accessor.renewArchiving.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishRenewal = resolve;
        })
    );
    const lease = workspaceArchiveLeaseService.hold('ws', 'attempt');
    await vi.advanceTimersByTimeAsync(3 * ARCHIVE_LEASE_RENEW_MS);
    expect(accessor.renewArchiving).toHaveBeenCalledOnce();

    let released = false;
    const release = lease.release().then(() => {
      released = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(false);
    finishRenewal(true);
    await release;
    expect(released).toBe(true);
  });

  it('retries a transient renewal error and stops the timer once the token loses ownership', async () => {
    accessor.renewArchiving
      .mockRejectedValueOnce(new Error('database is locked'))
      .mockResolvedValueOnce(false);
    const lease = workspaceArchiveLeaseService.hold('ws', 'attempt');
    await vi.advanceTimersByTimeAsync(5 * ARCHIVE_LEASE_RENEW_MS);
    expect(accessor.renewArchiving).toHaveBeenCalledTimes(2);
    await lease.release();
  });
});
