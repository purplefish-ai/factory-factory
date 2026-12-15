import type { workspaceDataService } from '@/backend/services/workspace';

type Logger = { warn(message: string, meta?: Record<string, unknown>): void };

/**
 * Persist each observed entry into Done so the column keeps its order across
 * restarts. Writes for one workspace run in order, so a quick exit and reentry
 * cannot leave the older value stored. A failed write is logged and skipped:
 * the column falls back to the latest message for that workspace after a restart.
 */
export function createDoneEntryWriter(
  data: Pick<typeof workspaceDataService, 'recordDoneEntry'>,
  logger: Logger
): (workspaceId: string, doneSince: string | null) => void {
  const pending = new Map<string, Promise<void>>();
  return (workspaceId, doneSince) => {
    const write = (pending.get(workspaceId) ?? Promise.resolve())
      .then(() => data.recordDoneEntry(workspaceId, doneSince))
      .catch((error: unknown) => {
        logger.warn('Failed to persist Done entry', {
          workspaceId,
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (pending.get(workspaceId) === write) {
          pending.delete(workspaceId);
        }
      });
    pending.set(workspaceId, write);
  };
}
