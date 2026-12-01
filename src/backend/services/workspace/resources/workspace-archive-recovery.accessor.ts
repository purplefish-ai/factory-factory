import { randomUUID } from 'node:crypto';
import { prisma } from '@/backend/db';

/**
 * Reads and writes for recovering interrupted archives. An ARCHIVING row's
 * `updatedAt` is its archive's lease: the archive renews it while it runs, and
 * whoever takes the row over claims it with a compare-and-swap on that value.
 */
class WorkspaceArchiveRecoveryAccessor {
  /**
   * IDs of the oldest ARCHIVING workspaces last written at or before `cutoff`.
   * Polled, so identifiers only; the archive reads each row it takes over.
   */
  async findStaleArchivingIds(cutoff: Date, take: number): Promise<string[]> {
    const rows = await prisma.workspace.findMany({
      where: { status: 'ARCHIVING', updatedAt: { lte: cutoff } },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take,
    });
    return rows.map((row) => row.id);
  }

  async claimArchiving(
    id: string,
    expectedUpdatedAt: Date,
    expectedAttemptId: string | null,
    archiveIncomplete: boolean,
    claimedAt: Date
  ) {
    const attemptId: string = randomUUID();
    const [row] = await prisma.workspace.updateManyAndReturn({
      where: {
        id,
        status: 'ARCHIVING',
        updatedAt: expectedUpdatedAt,
        archiveAttemptId: expectedAttemptId,
      },
      data: {
        updatedAt: claimedAt,
        archiveAttemptId: attemptId,
        ...(archiveIncomplete && { archiveIncomplete: true }),
      },
      select: { updatedAt: true, archiveIncomplete: true },
    });
    return row ? { ...row, attemptId } : null;
  }

  async renewArchiving(id: string, attemptId: string, renewedAt: Date): Promise<boolean> {
    const result = await prisma.workspace.updateMany({
      where: { id, status: 'ARCHIVING', archiveAttemptId: attemptId },
      data: { updatedAt: renewedAt },
    });
    return result.count > 0;
  }

  async ownsAttempt(id: string, attemptId: string): Promise<boolean> {
    const row = await prisma.workspace.findFirst({
      where: { id, status: 'ARCHIVING', archiveAttemptId: attemptId },
      select: { id: true },
    });
    return row !== null;
  }

  async checkpointRemoval(id: string, attemptId: string): Promise<boolean> {
    const result = await prisma.workspace.updateMany({
      where: { id, status: 'ARCHIVING', archiveAttemptId: attemptId },
      data: { archiveIncomplete: true },
    });
    return result.count > 0;
  }

  /** The IDs among `ids` of ARCHIVED workspaces in the project. */
  async findArchivedIds(projectId: string, ids: string[]): Promise<Set<string>> {
    const rows = await prisma.workspace.findMany({
      where: { projectId, status: 'ARCHIVED', id: { in: ids } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }
}

export const workspaceArchiveRecoveryAccessor = new WorkspaceArchiveRecoveryAccessor();
