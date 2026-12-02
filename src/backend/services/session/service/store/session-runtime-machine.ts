import { isDeepStrictEqual } from 'node:util';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import {
  SessionRuntimeCombinationReport,
  type SessionRuntimeWriter,
} from './session-runtime-combinations';
import type { SessionStore } from './session-store.types';

function selectWork(
  updates: Pick<SessionRuntimeState, 'phase' | 'processState' | 'activity' | 'work'>,
  previousWork: SessionRuntimeState['work']
): SessionRuntimeState['work'] {
  if (updates.processState !== 'alive') {
    return undefined;
  }
  if (Object.hasOwn(updates, 'work')) {
    return updates.work;
  }
  if (updates.phase === 'error' || updates.activity === 'IDLE') {
    return undefined;
  }
  return previousWork;
}

function sameRuntimeIgnoringTimestamp(a: SessionRuntimeState, b: SessionRuntimeState): boolean {
  const { updatedAt: _aUpdatedAt, ...aRest } = a;
  const { updatedAt: _bUpdatedAt, ...bRest } = b;
  return isDeepStrictEqual(aRest, bRest);
}

export class SessionRuntimeMachine {
  private readonly initialLaunches = new WeakMap<SessionStore, { idle: SessionRuntimeState }>();

  /** Bridge provisioning and first dispatch without treating ordinary queues as work. */
  beginInitialLaunch(store: SessionStore): () => void {
    if (
      store.runtime.activity === 'WORKING' ||
      !['idle', 'starting', 'loading'].includes(store.runtime.phase)
    ) {
      return () => undefined;
    }
    const baseline = this.initialLaunches.get(store)?.idle ?? store.runtime;
    // Starting hides the load phase, so finishLoad cannot clear it. Never restore
    // that transient spinner after the load has already completed.
    const idle: SessionRuntimeState = {
      ...baseline,
      phase: baseline.phase === 'loading' ? 'idle' : baseline.phase,
    };
    const launch = { idle };
    this.initialLaunches.set(store, launch);
    this.markRuntime(
      store,
      { phase: 'starting', processState: 'unknown', activity: 'IDLE' },
      { caller: 'beginInitialLaunch' }
    );
    return () => {
      if (this.initialLaunches.get(store) !== launch) {
        return;
      }
      this.initialLaunches.delete(store);
      this.markRuntime(
        store,
        { ...launch.idle, updatedAt: this.nowIso() },
        { replace: true, caller: 'releaseInitialLaunch' }
      );
    };
  }

  constructor(
    private readonly emitRuntimeDelta: (sessionId: string, runtime: SessionRuntimeState) => void,
    private readonly nowIso: () => string,
    private readonly clearSlashCommands?: (sessionId: string) => void,
    readonly combinationReport = new SessionRuntimeCombinationReport()
  ) {}

  markRuntime(
    store: SessionStore,
    updates: Pick<SessionRuntimeState, 'phase' | 'processState' | 'activity'> & {
      lastExit?: SessionRuntimeState['lastExit'];
      errorMessage?: SessionRuntimeState['errorMessage'];
      work?: SessionRuntimeState['work'];
      updatedAt?: string;
    },
    options?: { emitDelta?: boolean; replace?: boolean; caller?: SessionRuntimeWriter }
  ): void {
    const {
      lastExit: _lastExit,
      errorMessage: _errorMessage,
      activeHook,
      work: previousWork,
      ...previous
    } = store.runtime;
    const clearSlashCommands =
      updates.processState === 'stopped' && store.liveSlashCommands !== undefined;
    if (updates.processState === 'stopped') {
      store.liveSlashCommands = undefined;
    }
    const work = selectWork(updates, options?.replace ? undefined : previousWork);
    const before = store.runtime;
    store.runtime = {
      ...(options?.replace ? {} : previous),
      phase: updates.phase,
      processState: updates.processState,
      activity: updates.activity,
      ...(work ? { work } : {}),
      ...(activeHook ? { activeHook } : {}),
      ...(Object.hasOwn(updates, 'lastExit') ? { lastExit: updates.lastExit } : {}),
      ...(Object.hasOwn(updates, 'errorMessage') ? { errorMessage: updates.errorMessage } : {}),
      updatedAt: updates.updatedAt ?? this.nowIso(),
    };

    this.projectInitialLaunch(store);
    // Observation only: never changes the write above.
    this.combinationReport.record(
      store.sessionId,
      before,
      store.runtime,
      options?.caller ?? 'unlabelled'
    );

    if (options?.emitDelta !== false) {
      if (clearSlashCommands) {
        this.clearSlashCommands?.(store.sessionId);
      }
      // Repeated transitions to the same state (e.g. each background-task status
      // notification) only refresh the timestamp; skip the delta and its DB-backed
      // workspace summary refresh.
      if (sameRuntimeIgnoringTimestamp(before, store.runtime)) {
        return;
      }
      this.emitRuntimeDelta(store.sessionId, store.runtime);
    }
  }

  private projectInitialLaunch(store: SessionStore): void {
    const launch = this.initialLaunches.get(store);
    const { phase, processState } = store.runtime;
    if (launch && phase === 'idle' && processState === 'alive') {
      launch.idle = store.runtime;
      store.runtime = { ...store.runtime, phase: 'starting' };
    } else if (phase !== 'starting' && phase !== 'loading') {
      // Actual work, failure, and explicit stop end this launch generation.
      this.initialLaunches.delete(store);
    }
  }
}
