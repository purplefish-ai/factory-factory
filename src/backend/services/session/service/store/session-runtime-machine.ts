import { isDeepStrictEqual } from 'node:util';
import type {
  SessionRuntimeProcessState,
  SessionRuntimeState,
  SessionWorkState,
} from '@/shared/session-runtime';
import {
  SessionRuntimeCombinationReport,
  type SessionRuntimeWriter,
} from './session-runtime-combinations';
import type { SessionStore } from './session-store.types';

type LiveActivity = { working: boolean; work?: SessionWorkState };

function nowIso(): string {
  return new Date().toISOString();
}

const STALE_LOADING_RUNTIME_MAX_AGE_MS = 30_000;

function isStaleLoadingRuntime(runtime: SessionRuntimeState): boolean {
  if (runtime.phase !== 'loading' || runtime.processState === 'alive') {
    return false;
  }

  const updatedAtMs = Date.parse(runtime.updatedAt);
  if (Number.isNaN(updatedAtMs)) {
    return false;
  }

  return Date.now() - updatedAtMs > STALE_LOADING_RUNTIME_MAX_AGE_MS;
}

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

  static starting(processState: 'unknown' | 'alive', updatedAt = nowIso()): SessionRuntimeState {
    return { phase: 'starting', processState, activity: 'IDLE', updatedAt };
  }

  static idle(processState: SessionRuntimeProcessState, updatedAt = nowIso()): SessionRuntimeState {
    return { phase: 'idle', processState, activity: 'IDLE', updatedAt };
  }

  static promptStarted(work?: SessionWorkState): SessionRuntimeState {
    return this.liveActivity({
      working: true,
      work: work && { ...work, promptInFlight: true },
    });
  }

  static failed(
    processState: SessionRuntimeProcessState,
    errorMessage?: string,
    work?: SessionWorkState,
    updatedAt = nowIso()
  ): SessionRuntimeState {
    return {
      phase: 'error',
      processState,
      activity: 'IDLE',
      ...(errorMessage && { errorMessage }),
      ...(work && { work }),
      updatedAt,
    };
  }

  /** A provider limit needs recovery once the remaining work finishes. */
  static liveActivity(
    { working, work }: LiveActivity,
    pendingError?: string,
    updatedAt = nowIso()
  ): SessionRuntimeState {
    if (!working && pendingError) {
      return this.failed('alive', pendingError, work, updatedAt);
    }
    return {
      phase: working ? 'running' : 'idle',
      processState: 'alive',
      activity: working ? 'WORKING' : 'IDLE',
      ...(pendingError && { errorMessage: pendingError }),
      ...(work && { work }),
      updatedAt,
    };
  }

  /** Readiness finishes configuration. Only a reattached client can carry a prior turn. */
  static clientReady(live: LiveActivity, existing?: SessionRuntimeState): SessionRuntimeState {
    return existing?.processState === 'alive' && existing.phase !== 'starting'
      ? this.activityChanged(existing, live)
      : this.liveActivity(live);
  }

  static stopRequested(current: SessionRuntimeState, updatedAt = nowIso()): SessionRuntimeState {
    return { ...current, phase: 'stopping', activity: 'IDLE', updatedAt };
  }

  /** A task notification and a live read have the same precedence. Neither
   * starts a new prompt, completes configuration or cancels an explicit stop. */
  static activityChanged(
    current: SessionRuntimeState,
    live: LiveActivity,
    updatedAt = nowIso()
  ): SessionRuntimeState {
    if (current.phase === 'stopping') {
      return this.stopRequested({ ...current, work: live.work }, updatedAt);
    }
    if (current.phase === 'error' || (current.phase === 'starting' && !live.working)) {
      return { ...current, activity: 'IDLE', work: live.work, updatedAt };
    }
    const pendingError = current.phase === 'running' ? current.errorMessage : undefined;
    const next = this.liveActivity(live, pendingError, updatedAt);
    return current.activeHook ? { ...next, activeHook: current.activeHook } : next;
  }

  /** Reconcile process evidence without writing, publishing or advancing time. */
  static project(
    current: SessionRuntimeState,
    observation: { stopping: boolean; live?: LiveActivity }
  ): SessionRuntimeState {
    const { live, stopping } = observation;
    const { updatedAt } = current;
    if (stopping) {
      return this.stopRequested(
        live ? { ...current, processState: 'alive', work: live.work } : current,
        updatedAt
      );
    }
    if (live) {
      return this.activityChanged({ ...current, processState: 'alive' }, live, updatedAt);
    }
    if (isStaleLoadingRuntime(current)) {
      return { ...current, ...this.idle('stopped', updatedAt) };
    }
    return current;
  }

  processExited(store: SessionStore, code: number | null, expectedExit = false): boolean {
    const unexpected = !expectedExit && code !== 0;
    const timestamp = this.nowIso();
    this.markRuntime(
      store,
      {
        phase: unexpected ? 'error' : 'idle',
        processState: 'stopped',
        activity: 'IDLE',
        lastExit: { code, timestamp, unexpected },
        updatedAt: timestamp,
      },
      { replace: true, caller: 'markProcessExit' }
    );
    return unexpected;
  }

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
    this.markRuntime(store, SessionRuntimeMachine.starting('unknown', this.nowIso()), {
      replace: true,
      caller: 'beginInitialLaunch',
    });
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
      // Snapshots carry their own time. Stamp local transitions at the write.
      updatedAt: (options?.replace ? updates.updatedAt : undefined) ?? this.nowIso(),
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
