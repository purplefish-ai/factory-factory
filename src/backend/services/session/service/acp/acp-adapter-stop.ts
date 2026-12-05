import { createLogger } from '@/backend/services/logger.service';
import type { AcpProcessHandle } from './acp-process-handle';
import { raceWithSoftTimeout } from './acp-runtime-quiescence';

const logger = createLogger('acp-runtime-manager');
const STOP_TIMEOUT_MS = 5000;

/** Stops the adapter alone: SIGTERM, then SIGKILL. `stopAdapterProcessGroup` follows it. */
export async function terminateAdapterProcess(
  sessionId: string,
  handle: AcpProcessHandle
): Promise<void> {
  const hasExited = () => handle.child.exitCode !== null || handle.child.signalCode !== null;
  let terminationObserved = hasExited();
  let resolveOnTermination!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveOnTermination = () => {
      terminationObserved = true;
      resolve();
    };
    handle.child.once('exit', resolveOnTermination);
    handle.child.once('close', resolveOnTermination);
    if (hasExited()) {
      resolveOnTermination();
    }
  });

  try {
    sendProcessSignal(sessionId, handle, 'SIGTERM');
    await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
    if (terminationObserved || hasExited()) {
      return;
    }

    logger.warn('ACP process did not exit after SIGTERM, escalating to SIGKILL', {
      sessionId,
      pid: handle.getPid(),
    });
    try {
      sendProcessSignal(sessionId, handle, 'SIGKILL');
      await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
    } catch (error) {
      await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
      if (!(terminationObserved || hasExited())) {
        throw error;
      }
    }
  } finally {
    handle.child.removeListener('exit', resolveOnTermination);
    handle.child.removeListener('close', resolveOnTermination);
  }
}

function sendProcessSignal(
  sessionId: string,
  handle: AcpProcessHandle,
  signal: NodeJS.Signals
): void {
  if (!handle.child.kill(signal)) {
    throw new Error(`Failed to send ${signal} to ACP process for session ${sessionId}`);
  }
}
