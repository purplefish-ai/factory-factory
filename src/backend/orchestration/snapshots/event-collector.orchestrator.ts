/**
 * Event Collector Orchestrator
 *
 * Subscribes to all domain event sources and translates domain events into
 * snapshot store mutations through a per-workspace coalescing buffer.
 *
 * The coalescing strategy uses a trailing-edge debounce: when events arrive
 * for a workspace, fields are accumulated and the timer is reset. After the
 * window expires (default 150ms), accumulated fields are flushed in a single
 * store.upsert() call. This prevents expensive derived-state recomputation
 * and downstream WebSocket pushes for intermediate states.
 *
 * Import rules (EVNT-07 + circular dep avoidance):
 * - Event constants and dependency types from domain barrels
 * - Runtime event sources and stores supplied by the composition root
 * - NOT re-exported from orchestration/index.ts (circular dep risk)
 */

import { KeyedTrailingRunner } from '@/backend/lib/keyed-trailing-runner';
import {
  buildWorkspaceSessionSummaries,
  hasWorkingSessionSummary,
} from '@/backend/lib/session-summaries';
import type { getWorkspaceLinearContext } from '@/backend/orchestration/linear-config.helper';
import {
  RATCHET_DISPATCH_CHANGED,
  RATCHET_STATE_CHANGED,
  RATCHET_TOGGLED,
  type RatchetDispatchChangedEvent,
  type RatchetStateChangedEvent,
  type RatchetToggledEvent,
  type RatchetService,
} from '@/backend/orchestration/pull-requests/ratchet.service';
import type { InitializationSlotPool } from '@/backend/orchestration/workspace-lifecycle/init-queue/workspace-init-slots';
import type { fireLifecycleNotification } from '@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator';
import { workspaceActionTarget } from '@/backend/prompts/workspace-metadata';
import { SERVICE_LIMITS } from '@/backend/services/constants';
import {
  PR_DETACHED,
  PR_SNAPSHOT_UPDATED,
  PR_URL_ATTACHED,
  type PRSnapshotUpdatedEvent,
  type PRUrlAttachedEvent,
  type prFetchCoordinator,
  type prSnapshotService,
} from '@/backend/services/github';
import type { linearStateSyncService } from '@/backend/services/linear';
import type { createLogger } from '@/backend/services/logger.service';
import {
  RUN_SCRIPT_STATUS_CHANGED,
  type RunScriptStatusChangedEvent,
  type runScriptStateMachine,
} from '@/backend/services/run-script';
import type {
  chatEventForwarderService,
  sessionDataService,
  sessionDomainService,
  sessionInterceptorBridge,
  sessionLifecycleService,
} from '@/backend/services/session';
import type { terminalService } from '@/backend/services/terminal';
import type { SnapshotUpdateInput } from '@/backend/services/workspace';
import {
  type computePendingRequestType,
  WORKSPACE_CREATED,
  type WorkspaceCreatedEvent,
  WORKSPACE_STATE_CHANGED,
  type WorkspaceStateChangedEvent,
  type workspaceActivityService,
  type workspaceDataService,
  type workspaceSnapshotStore,
  type workspaceStateMachine,
} from '@/backend/services/workspace';
import { isOpenPrState, type PRState } from '@/shared/core';
import { projectWorkspaceSnapshotMetadata } from '@/shared/workspace-snapshot';
import {
  type IdleGitStatsPublicationDependencies,
  publishGitStatsOnIdle,
} from './idle-git-stats-publication.orchestrator';
import { subscribeInitQueuePublication } from './init-queue-publication.orchestrator';
import { LinearMergeCompletion } from './linear-merge-completion.orchestrator';
import { shouldRefreshRatchetForPrSwitch } from './pr-event-projection';
import { RatchetProjectionWorker } from './ratchet-projection.worker';
import { subscribeWorkspaceBranchPublication } from './workspace-branch-publication.orchestrator';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StoreInterface {
  upsert(
    workspaceId: string,
    update: SnapshotUpdateInput,
    source: string,
    timestamp?: number
  ): void;
  getByWorkspaceId(workspaceId: string):
    | {
        projectId: string;
        prNumber?: number | null;
        prUrl?: string | null;
        prState?: PRState;
        prs?: SnapshotUpdateInput['prs'];
      }
    | undefined;
  remove(workspaceId: string): boolean;
}

interface PendingUpdate {
  fields: SnapshotUpdateInput;
  sources: Set<string>;
  timer: NodeJS.Timeout | null;
}

interface EnqueueOptions {
  immediate?: boolean;
}

interface PendingRequestChangedEvent {
  sessionId: string;
  requestId: string;
  hasPending: boolean;
}

// ---------------------------------------------------------------------------
// EventCoalescer
// ---------------------------------------------------------------------------

const DEFAULT_WINDOW_MS = 150;
const IDLE_PR_REFRESH_COOLDOWN_MS = 30_000;
const SESSION_WORKSPACE_CACHE_MAX_ENTRIES = 5000;
let lastCoalescerTimestamp = 0;

function nextCoalescerTimestamp(): number {
  const timestamp = Math.max(Date.now(), lastCoalescerTimestamp + 1);
  lastCoalescerTimestamp = timestamp;
  return timestamp;
}

type Logger = Pick<ReturnType<typeof createLogger>, 'debug' | 'error' | 'info' | 'warn'>;

export type EventCollectorDependencies = {
  workspaceMetadata?: { schedule(sessionId: string, initialOnly?: boolean): Promise<void> };
  chatEventForwarderService: typeof chatEventForwarderService;
  computePendingRequestType: typeof computePendingRequestType;
  createLogger(component: string): Logger;
  getWorkspaceLinearContext: typeof getWorkspaceLinearContext;
  fireLifecycleNotification: typeof fireLifecycleNotification;
  gitOpsService?: IdleGitStatsPublicationDependencies['gitOpsService'];
  linearStateSyncService: typeof linearStateSyncService;
  prFetchCoordinator: typeof prFetchCoordinator;
  prSnapshotService: typeof prSnapshotService;
  ratchetService: RatchetService;
  runScriptStateMachine: typeof runScriptStateMachine;
  sessionDataService: typeof sessionDataService;
  sessionDomainService: typeof sessionDomainService;
  sessionInterceptorBridge: Pick<typeof sessionInterceptorBridge, 'getSessionConversationHistory'>;
  sessionLifecycleService: typeof sessionLifecycleService;
  terminalService: typeof terminalService;
  workspaceActivityService: typeof workspaceActivityService;
  workspaceDataService: typeof workspaceDataService;
  workspaceSnapshotStore: typeof workspaceSnapshotStore;
  workspaceStateMachine: typeof workspaceStateMachine;
  /** Absent in graphs that never initialize workspaces. */
  workspaceInitQueue?: Pick<InitializationSlotPool, 'onChange' | 'snapshot'>;
};

function requestImmediateRatchetCheck(state: EventCollectorState, workspaceId: string): void {
  void state.dependencies.ratchetService.checkWorkspaceById(workspaceId).catch((error) => {
    state.logger.warn('Failed immediate ratchet refresh after PR switch', {
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Per-workspace coalescing buffer that accumulates SnapshotUpdateInput fields
 * and flushes them in a single store.upsert() after a debounce window.
 *
 * Exported for direct unit testing.
 */
export class EventCoalescer {
  private pending = new Map<string, PendingUpdate>();

  constructor(
    private store: StoreInterface,
    private windowMs = DEFAULT_WINDOW_MS,
    private logger?: Pick<Logger, 'debug'>
  ) {}

  /**
   * Accumulate fields for a workspace. Resets the debounce timer on each call.
   */
  enqueue(
    workspaceId: string,
    fields: SnapshotUpdateInput,
    source: string,
    options?: EnqueueOptions
  ): void {
    let pending = this.pending.get(workspaceId);

    if (pending) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      Object.assign(pending.fields, fields);
      pending.sources.add(source);
    } else {
      pending = {
        fields: { ...fields },
        sources: new Set([source]),
        timer: null,
      };
      this.pending.set(workspaceId, pending);
    }

    if (options?.immediate) {
      this.flush(workspaceId);
      return;
    }

    pending.timer = setTimeout(() => this.flush(workspaceId), this.windowMs);
  }

  /**
   * Flush a single workspace's pending update to the store.
   */
  private flush(workspaceId: string): void {
    const pending = this.pending.get(workspaceId);
    if (!pending) {
      return;
    }

    this.pending.delete(workspaceId);

    // Guard: if workspace not in store AND pending fields lack projectId,
    // skip -- reconciliation (Phase 14) will seed it
    const existing = this.store.getByWorkspaceId(workspaceId);
    if (!(existing || pending.fields.projectId)) {
      this.logger?.debug('Skipping upsert for unknown workspace (awaiting reconciliation)', {
        workspaceId,
        sources: [...pending.sources],
      });
      return;
    }

    const source = [...pending.sources].join('+');
    this.store.upsert(workspaceId, pending.fields, source, nextCoalescerTimestamp());
  }

  /**
   * Flush all pending updates immediately. Used for server shutdown.
   */
  flushAll(): void {
    for (const [workspaceId, pending] of this.pending) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }

      const existing = this.store.getByWorkspaceId(workspaceId);
      if (!(existing || pending.fields.projectId)) {
        this.logger?.debug('Skipping upsert for unknown workspace during flushAll', {
          workspaceId,
          sources: [...pending.sources],
        });
        continue;
      }

      const source = [...pending.sources].join('+');
      this.store.upsert(workspaceId, pending.fields, source, nextCoalescerTimestamp());
    }
    this.pending.clear();
  }

  removeWorkspace(workspaceId: string): void {
    const pending = this.pending.get(workspaceId);
    if (pending?.timer) {
      clearTimeout(pending.timer);
    }
    this.pending.delete(workspaceId);
    this.store.remove(workspaceId);
  }

  /**
   * Number of workspaces with pending updates (for testing).
   */
  get pendingCount(): number {
    return this.pending.size;
  }
}

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

interface SessionSummaryRefresh {
  sources: Set<string>;
  timer?: NodeJS.Timeout;
}

interface SessionWorkspaceLookup {
  sources: Set<string>;
  removedWorkspaceIds: Set<string>;
}

class EventCollectorState {
  readonly logger: Logger;
  activeCoalescer: EventCoalescer | null = null;
  lastIdlePrRefreshByWorkspace = new Map<string, number>();
  linearMergeCompletion: LinearMergeCompletion | null = null;
  teardownListeners: Array<() => void> = [];
  ratchetProjection: RatchetProjectionWorker | null = null;
  readonly sessionRefreshes = new Map<string, SessionSummaryRefresh>();
  readonly sessionReads = new KeyedTrailingRunner();
  readonly sessionWorkspaceIds = new Map<string, string>();
  readonly sessionWorkspaceLookups = new Map<string, SessionWorkspaceLookup>();

  constructor(readonly dependencies: Readonly<EventCollectorDependencies>) {
    this.logger = dependencies.createLogger('event-collector');
  }
}

function removeWorkspaceWithState(state: EventCollectorState, workspaceId: string): void {
  if (state.activeCoalescer) {
    state.activeCoalescer.removeWorkspace(workspaceId);
  } else {
    state.dependencies.workspaceSnapshotStore.remove(workspaceId);
  }
  const refresh = state.sessionRefreshes.get(workspaceId);
  if (refresh) {
    clearTimeout(refresh.timer);
    state.sessionRefreshes.delete(workspaceId);
  }
  state.lastIdlePrRefreshByWorkspace.delete(workspaceId);
  for (const [sessionId, sessionWorkspaceId] of state.sessionWorkspaceIds) {
    if (sessionWorkspaceId === workspaceId) {
      state.sessionWorkspaceIds.delete(sessionId);
    }
  }
  for (const lookup of state.sessionWorkspaceLookups.values()) {
    lookup.removedWorkspaceIds.add(workspaceId);
  }
  state.linearMergeCompletion?.removeWorkspace(workspaceId);
  state.dependencies.workspaceActivityService.clearWorkspace(workspaceId);
  state.dependencies.prFetchCoordinator.removeWorkspace(workspaceId);
}

/**
 * Batch the read within the board's publication window. Events during the
 * window share one fresh membership/metadata read, and events during that
 * read request a trailing observation. The first deadline stays fixed.
 */
function refreshWorkspaceSessionSummaries(
  state: EventCollectorState,
  workspaceId: string,
  source: string,
  immediate = false
): void {
  const existing = state.sessionRefreshes.get(workspaceId);
  const refresh: SessionSummaryRefresh = existing ?? { sources: new Set() };
  refresh.sources.add(source);
  const read = () => {
    state.sessionReads.run(workspaceId, () =>
      loadWorkspaceSessionSummaries(state, workspaceId, refresh)
    );
  };
  if (immediate) {
    clearTimeout(refresh.timer);
    refresh.timer = undefined;
    state.sessionRefreshes.set(workspaceId, refresh);
    read();
  } else if (!existing) {
    state.sessionRefreshes.set(workspaceId, refresh);
    refresh.timer = setTimeout(() => {
      refresh.timer = undefined;
      read();
    }, DEFAULT_WINDOW_MS);
  } else if (!refresh.timer) {
    read();
  }
}

async function loadWorkspaceSessionSummaries(
  state: EventCollectorState,
  workspaceId: string,
  refresh: SessionSummaryRefresh
): Promise<void> {
  if (state.sessionRefreshes.get(workspaceId) !== refresh) {
    return;
  }
  const source = [...refresh.sources].join('+');
  refresh.sources.clear();
  try {
    // Use the start of the read for field clocks so that a newer reconciliation
    // or activity observation wins even if our read completes after it.
    const observedAt = nextCoalescerTimestamp();
    const sessions =
      await state.dependencies.sessionDataService.findAgentSessionsByWorkspaceId(workspaceId);
    const store = state.dependencies.workspaceSnapshotStore;
    if (
      state.sessionRefreshes.get(workspaceId) !== refresh ||
      !store.getByWorkspaceId(workspaceId)
    ) {
      return;
    }
    const pendingRequests = state.dependencies.chatEventForwarderService.getAllPendingRequests();
    const sessionSummaries = buildWorkspaceSessionSummaries(
      sessions,
      (sessionId) => state.dependencies.sessionLifecycleService.getRuntimeSnapshot(sessionId),
      pendingRequests
    );
    const pendingRequestType = state.dependencies.computePendingRequestType(sessionSummaries);
    store.upsert(
      workspaceId,
      {
        pendingRequestType,
        sessionSummaries,
        ...(sessionSummaries.length > 0 ? { hasHadSessions: true } : {}),
        isWorking: hasWorkingSessionSummary(sessionSummaries),
      },
      source,
      observedAt
    );
  } catch (error) {
    state.logger.warn('Failed to refresh workspace session summaries', {
      workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (refresh.sources.size === 0 && state.sessionRefreshes.get(workspaceId) === refresh) {
      state.sessionRefreshes.delete(workspaceId);
    }
  }
}

/**
 * Session rows never move between workspaces. Resolve a cold session's routing
 * once and let all of its waiting events share the result.
 */
async function refreshWorkspaceSessionSummariesForSession(
  state: EventCollectorState,
  coalescer: EventCoalescer,
  sessionId: string,
  source: string
): Promise<void> {
  if (state.activeCoalescer !== coalescer) {
    return;
  }
  const cached = state.sessionWorkspaceIds.get(sessionId);
  if (cached) {
    refreshWorkspaceSessionSummaries(state, cached, source);
    return;
  }
  const existing = state.sessionWorkspaceLookups.get(sessionId);
  if (existing?.removedWorkspaceIds.size === 0) {
    existing.sources.add(source);
    return;
  }
  const lookup: SessionWorkspaceLookup = {
    sources: new Set([source]),
    removedWorkspaceIds: new Set(),
  };
  state.sessionWorkspaceLookups.set(sessionId, lookup);
  try {
    const workspaceId =
      await state.dependencies.sessionDataService.findWorkspaceIdForSession(sessionId);
    // A stop, a newer lookup, or removal of this workspace invalidated this read.
    if (
      !workspaceId ||
      state.sessionWorkspaceLookups.get(sessionId) !== lookup ||
      lookup.removedWorkspaceIds.has(workspaceId)
    ) {
      return;
    }
    if (state.sessionWorkspaceIds.size >= SESSION_WORKSPACE_CACHE_MAX_ENTRIES) {
      state.sessionWorkspaceIds.clear();
    }
    state.sessionWorkspaceIds.set(sessionId, workspaceId);
    for (const reason of lookup.sources) {
      refreshWorkspaceSessionSummaries(state, workspaceId, reason);
    }
  } catch (error) {
    state.logger.warn('Failed to resolve workspace for session summary refresh', {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    if (state.sessionWorkspaceLookups.get(sessionId) === lookup) {
      state.sessionWorkspaceLookups.delete(sessionId);
    }
  }
}

/**
 * Project committed creation and state-change rows without extra I/O. Lifecycle
 * events may seed unknown entries after the state machine suppresses superseded
 * transitions; creation uses the store's separate insertion guard. Preserve DB
 * name/branch provenance in both paths. hasHadSessions stays with the optimistic
 * session-activity path so a lagging DB row cannot downgrade it.
 */
function buildWorkspaceSnapshotFields(
  workspace: WorkspaceStateChangedEvent['workspace'],
  status: WorkspaceStateChangedEvent['toStatus']
): SnapshotUpdateInput {
  return {
    ...projectWorkspaceSnapshotMetadata(workspace),
    status,
    projectId: workspace.projectId,
    name: workspace.name,
    nameUpdatedAt: workspace.updatedAt.getTime(),
    branchUpdatedAt: workspace.updatedAt.getTime(),
    branchName: workspace.branchName,
    createdAt: workspace.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Event collector lifecycle
// ---------------------------------------------------------------------------

function removeExpiredIdlePrCooldowns(cooldowns: Map<string, number>, now: number): void {
  for (const [id, refreshedAt] of cooldowns) {
    if (now - refreshedAt >= IDLE_PR_REFRESH_COOLDOWN_MS) {
      cooldowns.delete(id);
    }
  }
}

/**
 * Subscribe to all domain event sources and route events through the
 * coalescing buffer to the snapshot store.
 *
 * The dependencies are fixed when the graph is composed. Repeated starts are
 * idempotent, and stop detaches every listener registered here.
 */
function startEventCollectorWithState(state: EventCollectorState): void {
  if (state.activeCoalescer) {
    return;
  }

  const dependencies = state.dependencies;
  const coalescer = new EventCoalescer(
    dependencies.workspaceSnapshotStore,
    DEFAULT_WINDOW_MS,
    state.logger
  );
  state.activeCoalescer = coalescer;
  const linearMergeCompletion = new LinearMergeCompletion({
    getLinearContext: (workspaceId) => dependencies.getWorkspaceLinearContext(workspaceId),
    markIssueCompleted: (apiKey, issueId) =>
      dependencies.linearStateSyncService.markIssueCompleted(apiKey, issueId),
    logger: state.logger,
  });
  state.linearMergeCompletion = linearMergeCompletion;
  state.teardownListeners.push(
    subscribeWorkspaceBranchPublication(
      dependencies.workspaceDataService,
      dependencies.workspaceSnapshotStore
    )
  );
  if (dependencies.workspaceInitQueue) {
    state.teardownListeners.push(
      subscribeInitQueuePublication(
        dependencies.workspaceInitQueue,
        dependencies.workspaceSnapshotStore
      )
    );
  }
  const ratchetProjection = new RatchetProjectionWorker({
    read: (workspaceId) => dependencies.workspaceDataService.findRatchetProjection(workspaceId),
    publish: (workspaceId, fields, reasons) => {
      const previous = dependencies.workspaceSnapshotStore.getByWorkspaceId(workspaceId);
      const shouldRefreshRatchet =
        reasons.has('pr') && shouldRefreshRatchetForPrSwitch(previous, fields);
      coalescer.enqueue(
        workspaceId,
        fields,
        reasons.has('pr') ? 'projection:pr_authoritative' : 'projection:ratchet_authoritative',
        { immediate: true }
      );
      if (!reasons.has('pr')) {
        return;
      }
      if (shouldRefreshRatchet) {
        requestImmediateRatchetCheck(state, workspaceId);
      }
      linearMergeCompletion.observeAcceptedProjection(workspaceId, fields);
    },
    logger: state.logger,
  });
  state.ratchetProjection = ratchetProjection;
  state.lastIdlePrRefreshByWorkspace.clear();

  const refreshPrSnapshotOnIdle = (workspaceId: string): void => {
    const now = Date.now();
    const lastRefresh = state.lastIdlePrRefreshByWorkspace.get(workspaceId);
    if (lastRefresh !== undefined && now - lastRefresh < IDLE_PR_REFRESH_COOLDOWN_MS) {
      return;
    }
    if (
      !state.lastIdlePrRefreshByWorkspace.has(workspaceId) &&
      state.lastIdlePrRefreshByWorkspace.size >= SERVICE_LIMITS.workspaceScopedCacheMaxEntries
    ) {
      // Preserve live cooldowns: idle refreshes are best-effort under capacity pressure.
      removeExpiredIdlePrCooldowns(state.lastIdlePrRefreshByWorkspace, now);
      if (
        state.lastIdlePrRefreshByWorkspace.size >= SERVICE_LIMITS.workspaceScopedCacheMaxEntries
      ) {
        return;
      }
    }
    state.lastIdlePrRefreshByWorkspace.set(workspaceId, now);

    void dependencies.prSnapshotService
      .refreshWorkspace(workspaceId, { force: false })
      .then((result) => {
        if (result.success || result.reason === 'no_pr_url') {
          return;
        }
        state.logger.debug('Idle PR snapshot refresh did not return fresh data', {
          workspaceId,
          reason: result.reason,
        });
      })
      .catch((error) => {
        state.logger.debug('Idle PR snapshot refresh failed', {
          workspaceId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const workspaceCreatedHandler = (event: WorkspaceCreatedEvent) => {
    dependencies.workspaceSnapshotStore.seedCreated(
      event.workspaceId,
      buildWorkspaceSnapshotFields(event.workspace, event.workspace.status),
      nextCoalescerTimestamp()
    );
  };
  dependencies.workspaceStateMachine.on(WORKSPACE_CREATED, workspaceCreatedHandler);
  state.teardownListeners.push(() =>
    dependencies.workspaceStateMachine.off(WORKSPACE_CREATED, workspaceCreatedHandler)
  );

  // 1. Workspace state changes
  const workspaceStateChangedHandler = (event: WorkspaceStateChangedEvent) => {
    if (event.toStatus === 'ARCHIVED') {
      ratchetProjection.setArchived(event.workspaceId, true);
      // Immediate removal for UI feedback -- no coalescing delay
      removeWorkspaceWithState(state, event.workspaceId);
      // Archive cleanup already stopped these before ARCHIVING → ARCHIVED, but
      // terminal creation is not gated on ARCHIVING; sweep anything opened since.
      void Promise.allSettled([
        dependencies.sessionLifecycleService.stopWorkspaceSessions(event.workspaceId, {
          reason: 'WORKSPACE_ARCHIVED',
        }),
        Promise.resolve().then(() => {
          dependencies.terminalService.destroyWorkspaceTerminals(event.workspaceId);
        }),
      ]).then((results) => {
        const cleanupErrors = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : []
        );

        if (cleanupErrors.length > 0) {
          state.logger.warn(
            'Failed to cleanup archived workspace resources from state change event',
            {
              workspaceId: event.workspaceId,
              errors: cleanupErrors.map((error) =>
                error instanceof Error ? error.message : String(error)
              ),
            }
          );
        }
      });
      return;
    }
    ratchetProjection.setArchived(event.workspaceId, false);
    coalescer.enqueue(
      event.workspaceId,
      buildWorkspaceSnapshotFields(event.workspace, event.toStatus),
      'event:workspace_state_changed',
      { immediate: true }
    );
  };
  dependencies.workspaceStateMachine.on(WORKSPACE_STATE_CHANGED, workspaceStateChangedHandler);
  state.teardownListeners.push(() =>
    dependencies.workspaceStateMachine.off(WORKSPACE_STATE_CHANGED, workspaceStateChangedHandler)
  );

  // 2. PR snapshot updates
  const prSnapshotUpdatedHandler = (event: PRSnapshotUpdatedEvent) => {
    if (
      (event.prState === 'MERGED' || event.prState === 'CLOSED') &&
      event.prState !== event.previousPrState
    ) {
      refreshWorkspaceSessionSummaries(state, event.workspaceId, 'event:pr_completion', true);
    }
    if (event.prEventsCreated) {
      void dependencies.ratchetService.wakePendingEvents(event.workspaceId).catch((error) => {
        state.logger.warn('PR delivery wake deferred after observation', {
          workspaceId: event.workspaceId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    // Observed states are enriched, so a PR first seen as a draft or already
    // reviewed is still a newly opened PR. Only NONE → open notifies; later
    // transitions between open states (e.g. DRAFT → OPEN) do not repeat it.
    if (event.previousPrState === 'NONE' && isOpenPrState(event.prState)) {
      void dependencies
        .fireLifecycleNotification(event.workspaceId, 'A pull request has been opened.')
        .catch((error) => {
          state.logger.warn('Failed to persist PR-open lifecycle notification', {
            workspaceId: event.workspaceId,
            prId: event.prId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
    ratchetProjection.request(event.workspaceId, 'pr');
  };
  dependencies.prSnapshotService.on(PR_SNAPSHOT_UPDATED, prSnapshotUpdatedHandler);
  state.teardownListeners.push(() =>
    dependencies.prSnapshotService.off(PR_SNAPSHOT_UPDATED, prSnapshotUpdatedHandler)
  );

  const prUrlAttachedHandler = (event: PRUrlAttachedEvent) => {
    ratchetProjection.request(event.workspaceId, 'pr');
  };
  dependencies.prSnapshotService.on(PR_URL_ATTACHED, prUrlAttachedHandler);
  state.teardownListeners.push(() =>
    dependencies.prSnapshotService.off(PR_URL_ATTACHED, prUrlAttachedHandler)
  );

  const prDetachedHandler = (event: { workspaceId: string }) => {
    ratchetProjection.request(event.workspaceId, 'pr');
  };
  dependencies.prSnapshotService.on(PR_DETACHED, prDetachedHandler);
  state.teardownListeners.push(() =>
    dependencies.prSnapshotService.off(PR_DETACHED, prDetachedHandler)
  );

  // 3. Ratchet state changes
  const ratchetStateChangedHandler = (event: RatchetStateChangedEvent) => {
    ratchetProjection.request(event.workspaceId);
  };
  dependencies.ratchetService.on(RATCHET_STATE_CHANGED, ratchetStateChangedHandler);
  state.teardownListeners.push(() =>
    dependencies.ratchetService.off(RATCHET_STATE_CHANGED, ratchetStateChangedHandler)
  );

  // 4. Ratchet enabled/disabled toggles
  const ratchetToggledHandler = (event: RatchetToggledEvent) => {
    coalescer.enqueue(
      event.workspaceId,
      { ratchetEnabled: event.enabled, ratchetState: event.ratchetState },
      'event:ratchet_toggled',
      { immediate: true }
    );
    ratchetProjection.request(event.workspaceId);
  };
  dependencies.ratchetService.on(RATCHET_TOGGLED, ratchetToggledHandler);
  state.teardownListeners.push(() =>
    dependencies.ratchetService.off(RATCHET_TOGGLED, ratchetToggledHandler)
  );

  // 5. Ratchet dispatch ownership changes
  const ratchetDispatchChangedHandler = (event: RatchetDispatchChangedEvent) => {
    ratchetProjection.request(event.workspaceId);
  };
  dependencies.ratchetService.on(RATCHET_DISPATCH_CHANGED, ratchetDispatchChangedHandler);
  state.teardownListeners.push(() =>
    dependencies.ratchetService.off(RATCHET_DISPATCH_CHANGED, ratchetDispatchChangedHandler)
  );

  // 6. Run-script status changes
  const runScriptStatusChangedHandler = (event: RunScriptStatusChangedEvent) => {
    coalescer.enqueue(
      event.workspaceId,
      { runScriptStatus: event.toStatus },
      'event:run_script_status_changed'
    );
  };
  dependencies.runScriptStateMachine.on(RUN_SCRIPT_STATUS_CHANGED, runScriptStatusChangedHandler);
  state.teardownListeners.push(() =>
    dependencies.runScriptStateMachine.off(RUN_SCRIPT_STATUS_CHANGED, runScriptStatusChangedHandler)
  );

  // 6. Workspace activity (active)
  const workspaceActiveHandler = ({ workspaceId }: { workspaceId: string }) => {
    coalescer.enqueue(
      workspaceId,
      { isWorking: true, hasHadSessions: true },
      'event:workspace_active',
      { immediate: true }
    );
  };
  dependencies.workspaceActivityService.on('workspace_active', workspaceActiveHandler);
  state.teardownListeners.push(() =>
    dependencies.workspaceActivityService.off('workspace_active', workspaceActiveHandler)
  );

  // 7. Workspace activity (idle)
  const workspaceIdleHandler = ({ workspaceId }: { workspaceId: string }) => {
    coalescer.enqueue(
      workspaceId,
      { isWorking: false, hasHadSessions: true },
      'event:workspace_idle',
      { immediate: true }
    );
    refreshPrSnapshotOnIdle(workspaceId);
    publishGitStatsOnIdle(
      {
        ...dependencies,
        logger: state.logger,
        isCurrent: () => state.activeCoalescer === coalescer,
      },
      workspaceId
    );
  };
  dependencies.workspaceActivityService.on('workspace_idle', workspaceIdleHandler);
  state.teardownListeners.push(() =>
    dependencies.workspaceActivityService.off('workspace_idle', workspaceIdleHandler)
  );

  // 8. Session-level activity changes (running/idle transitions)
  const sessionActivityChangedHandler = ({
    workspaceId,
  }: {
    workspaceId: string;
    sessionId: string;
    isWorking: boolean;
  }) => {
    refreshWorkspaceSessionSummaries(state, workspaceId, 'event:session_activity_changed');
  };
  dependencies.workspaceActivityService.on(
    'session_activity_changed',
    sessionActivityChangedHandler
  );
  state.teardownListeners.push(() =>
    dependencies.workspaceActivityService.off(
      'session_activity_changed',
      sessionActivityChangedHandler
    )
  );

  // 9. Prime session summaries on startup so fresh clients have tab runtime
  // state before the first activity transition or reconciliation tick.
  for (const workspaceId of dependencies.workspaceSnapshotStore.getAllWorkspaceIds()) {
    refreshWorkspaceSessionSummaries(state, workspaceId, 'event:collector_startup');
  }

  // 10. Pending interactive request transitions (set/clear)
  const pendingRequestChangedHandler = ({ sessionId }: PendingRequestChangedEvent) => {
    void refreshWorkspaceSessionSummariesForSession(
      state,
      coalescer,
      sessionId,
      'event:pending_request_changed'
    );
  };
  dependencies.sessionDomainService.on('pending_request_changed', pendingRequestChangedHandler);
  state.teardownListeners.push(() =>
    dependencies.sessionDomainService.off('pending_request_changed', pendingRequestChangedHandler)
  );
  const runtimeChangedHandler = ({ sessionId }: { sessionId: string }) => {
    void refreshWorkspaceSessionSummariesForSession(
      state,
      coalescer,
      sessionId,
      'event:session_runtime_changed'
    );
  };
  const sourceChanged = ({
    sessionId,
    checkTranscript,
    cancelPending,
  }: {
    sessionId: string;
    checkTranscript?: boolean;
    cancelPending?: boolean;
  }) => {
    // Hydration and tool backfills can replace a transcript without changing its final reply.
    const target = checkTranscript
      ? workspaceActionTarget(
          dependencies.sessionInterceptorBridge.getSessionConversationHistory(sessionId, '')
        )
      : undefined;
    const change = cancelPending
      ? dependencies.sessionDataService.releaseAction(sessionId)
      : dependencies.sessionDataService.reconcileAction(sessionId, target);
    void change.catch((error) => {
      state.logger.warn('Failed to retire inferred action', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  const actionChanged = ({ sessionId }: { sessionId: string }) => {
    void refreshWorkspaceSessionSummariesForSession(
      state,
      coalescer,
      sessionId,
      'event:inferred_action_changed'
    );
  };
  dependencies.sessionDomainService.on('action_source_changed', sourceChanged);
  dependencies.sessionDomainService.on('inferred_action_changed', actionChanged);
  state.teardownListeners.push(() => {
    dependencies.sessionDomainService.off('action_source_changed', sourceChanged);
    dependencies.sessionDomainService.off('inferred_action_changed', actionChanged);
  });
  dependencies.sessionDomainService.on('runtime_changed', runtimeChangedHandler);
  const userMessageCommittedHandler = ({ sessionId }: { sessionId: string }) => {
    void dependencies.workspaceMetadata?.schedule(sessionId, true);
  };
  dependencies.sessionDomainService.on('user_message_committed', userMessageCommittedHandler);
  state.teardownListeners.push(() =>
    dependencies.sessionDomainService.off('user_message_committed', userMessageCommittedHandler)
  );
  state.teardownListeners.push(() =>
    dependencies.sessionDomainService.off('runtime_changed', runtimeChangedHandler)
  );

  state.logger.info('Event collector started');
}

// ---------------------------------------------------------------------------
// stopEventCollector
// ---------------------------------------------------------------------------

/**
 * Flush all pending coalesced updates and release the coalescer.
 * Called during server shutdown before domain services stop.
 */
function stopEventCollectorWithState(state: EventCollectorState): void {
  for (const teardown of state.teardownListeners.splice(0).reverse()) {
    teardown();
  }
  state.ratchetProjection?.stop();
  state.ratchetProjection = null;

  if (state.activeCoalescer) {
    state.activeCoalescer.flushAll();
    state.activeCoalescer = null;
    state.lastIdlePrRefreshByWorkspace.clear();
    for (const refresh of state.sessionRefreshes.values()) {
      clearTimeout(refresh.timer);
    }
    state.sessionRefreshes.clear();
    state.sessionReads.clear();
    state.sessionWorkspaceIds.clear();
    state.sessionWorkspaceLookups.clear();
    state.linearMergeCompletion?.stop();
    state.linearMergeCompletion = null;
    state.logger.info('Event collector stopped');
  }
}

export class EventCollectorOrchestrator {
  private readonly state: EventCollectorState;

  constructor(dependencies: Readonly<EventCollectorDependencies>) {
    this.state = new EventCollectorState(dependencies);
  }

  start(): void {
    startEventCollectorWithState(this.state);
  }

  stop(): void {
    stopEventCollectorWithState(this.state);
  }

  removeWorkspace(workspaceId: string): void {
    removeWorkspaceWithState(this.state, workspaceId);
  }
}

export function createEventCollectorOrchestrator(
  dependencies: Readonly<EventCollectorDependencies>
): EventCollectorOrchestrator {
  return new EventCollectorOrchestrator(dependencies);
}
