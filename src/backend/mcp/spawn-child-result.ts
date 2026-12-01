import { z } from 'zod';
import { countWorkspacesAhead } from '@/shared/workspace-init-queue-copy';

const spawnChildResultSchema = z.object({
  workspaceId: z.string(),
  initQueuePosition: z.number().int().nonnegative().nullable().optional(),
});

/** Tool result text for `spawn_child_workspace`, from the `workspace.createChild` result. */
export function describeSpawnedChild(result: unknown): string {
  const parsed = spawnChildResultSchema.safeParse(result);
  if (!parsed.success) {
    return 'Child workspace created successfully. Workspace ID: unknown';
  }
  const { workspaceId, initQueuePosition } = parsed.data;
  const created = `Child workspace created successfully. Workspace ID: ${workspaceId}`;
  if (initQueuePosition === null || initQueuePosition === undefined) {
    return created;
  }
  const ahead =
    initQueuePosition === 0
      ? 'it is next'
      : `${countWorkspacesAhead(initQueuePosition)} ahead of it`;
  return `${created}\nIt is waiting to set up (${ahead}); setup runs in queue order. Its first task starts when setup finishes. You can message it now; messages wait in its queue.`;
}
