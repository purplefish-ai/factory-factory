import type { SessionStore, SnapshotReason } from './session-store.types';

export function handleProcessExit(options: {
  store: SessionStore;
  code: number | null;
  expectedExit?: boolean;
  preserveQueuedInput?: boolean;
  nowIso: () => string;
  markRuntime: (
    store: SessionStore,
    updates: {
      phase: 'error' | 'idle';
      processState: 'stopped';
      activity: 'IDLE';
      lastExit: { code: number | null; timestamp: string; unexpected: boolean };
    }
  ) => void;
  forwardSnapshot: (
    store: SessionStore,
    options: { reason: SnapshotReason; includeParitySnapshot: boolean }
  ) => void;
}): boolean {
  const { store, code, expectedExit, nowIso, markRuntime, forwardSnapshot } = options;
  const unexpected = !expectedExit && code !== 0;

  if (!options.preserveQueuedInput) {
    store.queue = [];
  }
  store.pendingInteractiveRequest = null;
  store.initialized = false;

  markRuntime(store, {
    phase: unexpected ? 'error' : 'idle',
    processState: 'stopped',
    activity: 'IDLE',
    lastExit: {
      code,
      timestamp: nowIso(),
      unexpected,
    },
  });

  forwardSnapshot(store, {
    reason: 'process_exit_reset',
    includeParitySnapshot: true,
  });

  return unexpected;
}
