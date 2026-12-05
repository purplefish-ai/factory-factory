import type { ChildProcess } from 'node:child_process';
import { createLogger } from '@/backend/services/logger.service';
import { stopOwnedRuntimeGroup } from './acp-owned-group';

const logger = createLogger('acp-runtime-manager');
/** SIGTERM first, SIGKILL halfway through, then give up and report. */
const ADAPTER_GROUP_STOP_TIMEOUT_MS = 5000;

/**
 * The adapter's process group also holds what it started: the provider CLI, the CLI's probes
 * and tool commands. Those outlive the adapter by a few writes when it exits, so a stop waits
 * for the whole group, escalating from SIGTERM to SIGKILL. An unconfirmed group is logged,
 * not thrown: the adapter itself is gone and its session can still be released.
 */
export async function stopAdapterProcessGroup(
  adapter: { child: ChildProcess; processGroup?: number },
  sessionId: string
): Promise<void> {
  if (adapter.processGroup === undefined) {
    return;
  }
  const status = await stopOwnedRuntimeGroup(
    { child: adapter.child, ownedProcessGroup: adapter.processGroup },
    { timeoutMs: ADAPTER_GROUP_STOP_TIMEOUT_MS }
  );
  if (status !== 'LOCAL_RUNTIME_GROUP_STOPPED') {
    logger.warn('ACP adapter process group did not confirm exit', {
      sessionId,
      processGroup: adapter.processGroup,
    });
  }
}
