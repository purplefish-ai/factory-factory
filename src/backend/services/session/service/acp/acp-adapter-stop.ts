import type { ChildProcess } from 'node:child_process';
import { createLogger } from '@/backend/services/logger.service';
import { stopAdapterProcessGroup } from './acp-adapter-group';
import { raceWithSoftTimeout } from './acp-runtime-quiescence';

const logger = createLogger('acp-runtime-manager');
const STOP_TIMEOUT_MS = 5000;

/**
 * Stops an adapter (SIGTERM, then SIGKILL), then its process group. The group is stopped even
 * when the adapter had already exited or could not be signalled; that error still rejects.
 */
export async function stopAdapter(
  sessionId: string,
  adapter: { child: ChildProcess; processGroup?: number }
): Promise<void> {
  try {
    await terminateAdapterProcess(sessionId, adapter.child);
  } finally {
    await stopAdapterProcessGroup(adapter, sessionId);
  }
}

/** Stops the adapter alone: SIGTERM, then SIGKILL; an exited adapter is left alone. */
export async function terminateAdapterProcess(
  sessionId: string,
  child: ChildProcess
): Promise<void> {
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (hasExited()) {
    return;
  }
  let terminationObserved = hasExited();
  let resolveOnTermination!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveOnTermination = () => {
      terminationObserved = true;
      resolve();
    };
    child.once('exit', resolveOnTermination);
    child.once('close', resolveOnTermination);
    if (hasExited()) {
      resolveOnTermination();
    }
  });

  try {
    sendProcessSignal(sessionId, child, 'SIGTERM');
    await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
    if (terminationObserved || hasExited()) {
      return;
    }

    logger.warn('ACP process did not exit after SIGTERM, escalating to SIGKILL', {
      sessionId,
      pid: child.pid,
    });
    try {
      sendProcessSignal(sessionId, child, 'SIGKILL');
      await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
    } catch (error) {
      await raceWithSoftTimeout(exitPromise, STOP_TIMEOUT_MS);
      if (!(terminationObserved || hasExited())) {
        throw error;
      }
    }
  } finally {
    child.removeListener('exit', resolveOnTermination);
    child.removeListener('close', resolveOnTermination);
  }
}

function sendProcessSignal(sessionId: string, child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.kill(signal)) {
    throw new Error(`Failed to send ${signal} to ACP process for session ${sessionId}`);
  }
}
