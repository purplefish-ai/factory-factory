import type { workspaceDataService } from '@/backend/services/workspace';

type Logger = { warn(message: string, meta?: Record<string, unknown>): void };

export type DoneEntryWriter = {
  write(workspaceId: string, doneSince: string | null): void;
  /** Settles every queued write, including any queued while draining. */
  drain(): Promise<void>;
};

/**
 * Persist each observed entry into Done so the column keeps its order across
 * restarts. Writes for one workspace run in order, so a quick exit and reentry
 * cannot leave the older value stored; shutdown drains them before the
 * database closes. A failed write is logged and skipped: after a restart that
 * workspace falls back to its latest message.
 */
export function createDoneEntryWriter(
  data: Pick<typeof workspaceDataService, 'recordDoneEntry'>,
  logger: Logger
): DoneEntryWriter {
  const pending = new Map<string, Promise<void>>();
  return {
    write(workspaceId, doneSince) {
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
    },
    async drain() {
      while (pending.size > 0) {
        await Promise.all(pending.values());
      }
    },
  };
}
