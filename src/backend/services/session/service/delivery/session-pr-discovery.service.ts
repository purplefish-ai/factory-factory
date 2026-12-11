import type { createLogger } from '@/backend/services/logger.service';
import type { SessionLifecycleWorkspaceBridge } from '@/backend/services/session/service/bridges';

type Logger = ReturnType<typeof createLogger>;

/**
 * After a successful prompt turn or session exit, make the workspace eligible
 * for batched PR discovery. The scheduler performs the GitHub lookup so completion
 * stays lightweight and does not bypass discovery backoff coordination. Turns
 * reset the backoff as well as exits because ACP processes stay alive between
 * turns: waiting for exit alone can leave a newly opened PR undiscovered after
 * its checks fail.
 */
export async function schedulePRDiscovery(
  workspaceId: string,
  logger: Logger,
  workspace: Pick<SessionLifecycleWorkspaceBridge, 'resetPRDiscoveryBackoff'>
): Promise<void> {
  try {
    await workspace.resetPRDiscoveryBackoff(workspaceId);
  } catch (error) {
    // Fire-and-forget: log but don't surface to caller.
    logger.debug('PR discovery backoff reset failed', {
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
