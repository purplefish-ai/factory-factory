import { toError } from '@/backend/lib/error-utils';
import { createLogger } from '@/backend/services/logger.service';
import { workspaceArchiveRecoveryAccessor } from '@/backend/services/workspace/resources/workspace-archive-recovery.accessor';

const logger = createLogger('workspace-archive-lease');

/** How often an archive in progress renews its row's lease (`updatedAt`). */
export const ARCHIVE_LEASE_RENEW_MS = 15_000;

/**
 * An ARCHIVING row whose lease is this old has missed eight renewals, so its
 * archive is presumed gone; a process suspended for longer may still be
 * archiving it (see the decision record). Renewal runs on a timer, not between
 * archive steps, so a slow snapshot or session stop does not delay it.
 */
export const ARCHIVE_LEASE_STALE_MS = 2 * 60_000;

/** The lease an archive holds on its ARCHIVING row while it runs. */
export interface ArchiveLease {
  /** Stop renewing and wait for an in-flight renewal. */
  release(): Promise<void>;
}

class WorkspaceArchiveLeaseService {
  isStale(updatedAt: Date, now = Date.now()): boolean {
    return now - updatedAt.getTime() >= ARCHIVE_LEASE_STALE_MS;
  }

  /** IDs of the oldest stale ARCHIVING rows (see `isStale`), at most `limit`. */
  findStaleIds(limit: number): Promise<string[]> {
    return workspaceArchiveRecoveryAccessor.findStaleArchivingIds(
      new Date(Date.now() - ARCHIVE_LEASE_STALE_MS),
      limit
    );
  }

  /** Install the token and removal evidence in the same observed-row CAS. */
  claim(
    workspaceId: string,
    observedUpdatedAt: Date,
    expectedAttemptId: string | null,
    archiveIncomplete: boolean
  ) {
    const stamp = new Date(Math.max(Date.now(), observedUpdatedAt.getTime() + 1));
    return workspaceArchiveRecoveryAccessor.claimArchiving(
      workspaceId,
      observedUpdatedAt,
      expectedAttemptId,
      archiveIncomplete,
      stamp
    );
  }

  ownsAttempt(workspaceId: string, attemptId: string) {
    return workspaceArchiveRecoveryAccessor.ownsAttempt(workspaceId, attemptId);
  }

  checkpointRemoval(workspaceId: string, attemptId: string) {
    return workspaceArchiveRecoveryAccessor.checkpointRemoval(workspaceId, attemptId);
  }

  /** Renew the row's lease every `ARCHIVE_LEASE_RENEW_MS` until released or ownership is lost. */
  hold(workspaceId: string, attemptId: string): ArchiveLease {
    let renewal: Promise<void> | null = null;
    const renew = async () => {
      const renewedAt = new Date();
      try {
        const renewed = await workspaceArchiveRecoveryAccessor.renewArchiving(
          workspaceId,
          attemptId,
          renewedAt
        );
        if (!renewed) {
          clearInterval(timer);
        }
      } catch (error) {
        logger.warn('Failed to renew archive lease', {
          workspaceId,
          error: toError(error).message,
        });
      }
    };
    const timer = setInterval(() => {
      renewal ??= renew().finally(() => {
        renewal = null;
      });
    }, ARCHIVE_LEASE_RENEW_MS);
    timer.unref?.();
    return {
      async release() {
        clearInterval(timer);
        await renewal;
      },
    };
  }
}

export const workspaceArchiveLeaseService = new WorkspaceArchiveLeaseService();
