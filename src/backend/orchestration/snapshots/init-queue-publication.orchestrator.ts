import type { InitializationSlotPool } from '@/backend/orchestration/workspace-lifecycle/init-queue/workspace-init-slots';
import type { WorkspaceSnapshotStore } from '@/backend/services/workspace';

/**
 * Publish each waiting workspace's provisioning queue position, and null once it
 * leaves the queue. Only changed positions are written; the store keeps a
 * position for an entry that does not exist yet.
 */
export function subscribeInitQueuePublication(
  queue: Pick<InitializationSlotPool, 'onChange' | 'snapshot'>,
  store: Pick<WorkspaceSnapshotStore, 'publishInitQueuePosition'>
): () => void {
  let published = new Map<string, number>();
  const publish = (snapshot: ReturnType<InitializationSlotPool['snapshot']>) => {
    const next = new Map(snapshot.waiting.map((waiter, index) => [waiter.workspaceId, index]));
    for (const [workspaceId, position] of next) {
      if (published.get(workspaceId) !== position) {
        store.publishInitQueuePosition(workspaceId, position);
      }
    }
    for (const workspaceId of published.keys()) {
      if (!next.has(workspaceId)) {
        store.publishInitQueuePosition(workspaceId, null);
      }
    }
    published = next;
  };
  publish(queue.snapshot());
  return queue.onChange(publish);
}
