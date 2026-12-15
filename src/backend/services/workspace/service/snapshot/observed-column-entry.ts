import type { WorkspaceSnapshotEntry } from '@/shared/workspace-snapshot';

type ColumnState = Pick<WorkspaceSnapshotEntry, 'kanbanColumn' | 'statusReason'>;

/**
 * Record observed entries. Waiting restarts with each new reason; Done only when
 * the workspace moves into the column. Hydrating an entry is not an observed move.
 */
export function applyObservedEntry(
  entry: WorkspaceSnapshotEntry,
  previous: ColumnState,
  isNewEntry: boolean,
  timestamp: number
): void {
  const observedAt = isNewEntry ? null : new Date(timestamp).toISOString();
  if (isNewEntry || entry.statusReason.code !== previous.statusReason.code) {
    entry.waitingSince = entry.kanbanColumn === 'WAITING' ? observedAt : null;
  }
  if (isNewEntry || entry.kanbanColumn !== previous.kanbanColumn) {
    entry.doneSince = entry.kanbanColumn === 'DONE' ? observedAt : null;
  }
}

/**
 * The Done entry this process believes is stored for each workspace. Unknown
 * until the stored value is restored; after that, the store is its only writer,
 * so a change is reported only when the entry differs from what was written.
 */
export class PersistedDoneEntries {
  private readonly stored = new Map<string, string | null>();

  /** Returns false once the stored value is already known. */
  restore(workspaceId: string, doneAt: string | null): boolean {
    if (this.stored.has(workspaceId)) {
      return false;
    }
    this.stored.set(workspaceId, doneAt);
    return true;
  }

  /** Returns true when `doneSince` must be written. */
  claimWrite(workspaceId: string, doneSince: string | null): boolean {
    if (!this.stored.has(workspaceId) || this.stored.get(workspaceId) === doneSince) {
      return false;
    }
    this.stored.set(workspaceId, doneSince);
    return true;
  }

  remove(workspaceId: string): void {
    this.stored.delete(workspaceId);
  }

  clear(): void {
    this.stored.clear();
  }
}
