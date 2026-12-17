import type { ChatMessage, QueuedMessage } from '@/shared/acp-protocol';
import type { PendingInteractiveRequest } from '@/shared/pending-request-types';
import { createInitialSessionRuntimeState } from '@/shared/session-runtime';
import { isHookOutcomeMessage, isPRUpdateOutcomeMessage } from './session-local-transcript';
import { isHumanQueuedMessage, visibleQueue } from './session-queue';
import type { SessionStore } from './session-store.types';
import {
  rebuildTranscriptIndex,
  removeTranscriptMessageById,
  setNextOrderFromTranscript,
} from './session-transcript';

const HOOK_OUTCOME_RETENTION_MS = 10 * 60_000;
const MAX_TRACKED_HISTORY_RETRY_SESSIONS = 1024;

export type QueueLengthOptions = { includeDispatching?: boolean; humanOnly?: boolean };

export class SessionStoreRegistry {
  private readonly stores = new Map<string, SessionStore>();
  private readonly nextHistoryRetryAtBySession = new Map<string, number>();
  private readonly preservationOnlyStores = new Map<string, SessionStore>();
  private readonly preservedStoreCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();

  isCurrentStore(sessionId: string, store: SessionStore): boolean {
    return this.stores.get(sessionId) === store;
  }

  getExisting(sessionId: string): SessionStore | undefined {
    return this.stores.get(sessionId);
  }

  getOrCreate(sessionId: string): SessionStore {
    let store = this.stores.get(sessionId);
    if (!store) {
      store = {
        sessionId,
        initialized: false,
        historyHydrated: false,
        transcript: [],
        transcriptIdToIndex: new Map(),
        queue: [],
        recentRejections: [],
        pendingInteractiveRequest: null,
        runtime: createInitialSessionRuntimeState(),
        nextOrder: 0,
      };
      this.stores.set(sessionId, store);
    }
    return store;
  }

  getOrCreateActive(sessionId: string): SessionStore {
    const store = this.getOrCreate(sessionId);
    if (this.preservationOnlyStores.get(sessionId) === store) {
      this.preservationOnlyStores.delete(sessionId);
    }
    return store;
  }

  clearSession(sessionId: string, options?: { preserveRejections?: boolean }): void {
    const existing = this.stores.get(sessionId);
    const now = Date.now();
    const lastHookOutcome = options?.preserveRejections
      ? existing?.transcript.findLast(
          (message) =>
            isHookOutcomeMessage(message) &&
            Date.parse(message.timestamp) + HOOK_OUTCOME_RETENTION_MS > now
        )
      : undefined;
    const outcomesToPreserve = options?.preserveRejections
      ? existing?.transcript.filter(
          (message) => message === lastHookOutcome || isPRUpdateOutcomeMessage(message)
        )
      : undefined;
    const rejectionsToPreserve = options?.preserveRejections
      ? existing?.recentRejections.filter((rejection) => rejection.expiresAt > now)
      : undefined;
    this.cancelPreservedStoreCleanup(sessionId);
    this.preservationOnlyStores.delete(sessionId);
    this.nextHistoryRetryAtBySession.delete(sessionId);
    this.stores.delete(sessionId);
    if (rejectionsToPreserve?.length || outcomesToPreserve?.length) {
      const preservedStore = this.getOrCreate(sessionId);
      preservedStore.promptRevision = existing?.promptRevision;
      preservedStore.recentRejections = rejectionsToPreserve ?? [];
      preservedStore.transcript = outcomesToPreserve ?? [];
      rebuildTranscriptIndex(preservedStore);
      setNextOrderFromTranscript(preservedStore);
      preservedStore.nextOrder = Math.ceil(preservedStore.nextOrder);
      this.preservationOnlyStores.set(sessionId, preservedStore);
      this.schedulePreservedStoreCleanup(sessionId, preservedStore, lastHookOutcome);
    }
  }

  clearAllSessions(): void {
    for (const timer of this.preservedStoreCleanupTimers.values()) {
      clearTimeout(timer);
    }
    this.preservedStoreCleanupTimers.clear();
    this.preservationOnlyStores.clear();
    this.nextHistoryRetryAtBySession.clear();
    this.stores.clear();
  }

  getAllPendingRequests(): Map<string, PendingInteractiveRequest> {
    const pending = new Map<string, PendingInteractiveRequest>();
    for (const [sessionId, store] of this.stores.entries()) {
      if (store.pendingInteractiveRequest) {
        pending.set(sessionId, store.pendingInteractiveRequest);
      }
    }
    return pending;
  }

  hasQueuedWork(): boolean {
    return [...this.stores.values()].some(
      (store) => store.queue.length > 0 || (store.dispatching?.size ?? 0) > 0
    );
  }

  getQueueLength(sessionId: string, options?: QueueLengthOptions): number {
    const store = this.getExisting(sessionId);
    if (store && options?.humanOnly) {
      const messages = options.includeDispatching ? visibleQueue(store) : store.queue;
      return messages.filter(isHumanQueuedMessage).length;
    }
    const queued = store?.queue.length ?? 0;
    return options?.includeDispatching ? queued + (store?.dispatching?.size ?? 0) : queued;
  }

  getQueueSnapshot(sessionId: string): QueuedMessage[] {
    return [...this.getOrCreate(sessionId).queue];
  }

  setHistoryRetryAt(sessionId: string, retryAt: number): void {
    const now = Date.now();
    this.pruneExpiredHistoryRetryEntries(now);

    if (
      !this.nextHistoryRetryAtBySession.has(sessionId) &&
      this.nextHistoryRetryAtBySession.size >= MAX_TRACKED_HISTORY_RETRY_SESSIONS
    ) {
      this.evictHistoryRetryEntryWithEarliestRetryAt();
    }

    this.nextHistoryRetryAtBySession.set(sessionId, retryAt);
  }

  canAttemptHistoryHydration(sessionId: string): boolean {
    const now = Date.now();
    this.pruneExpiredHistoryRetryEntries(now);

    const retryAt = this.nextHistoryRetryAtBySession.get(sessionId);
    if (retryAt === undefined) {
      return true;
    }

    return retryAt <= now;
  }

  clearHistoryRetryCooldown(sessionId: string): void {
    this.nextHistoryRetryAtBySession.delete(sessionId);
  }

  private pruneExpiredHistoryRetryEntries(now: number): void {
    for (const [trackedSessionId, retryAt] of this.nextHistoryRetryAtBySession) {
      if (retryAt <= now) {
        this.nextHistoryRetryAtBySession.delete(trackedSessionId);
      }
    }
  }

  private evictHistoryRetryEntryWithEarliestRetryAt(): void {
    let sessionIdToEvict: string | undefined;
    let earliestRetryAt = Number.POSITIVE_INFINITY;

    for (const [trackedSessionId, retryAt] of this.nextHistoryRetryAtBySession) {
      if (retryAt < earliestRetryAt) {
        earliestRetryAt = retryAt;
        sessionIdToEvict = trackedSessionId;
      }
    }

    if (sessionIdToEvict) {
      this.nextHistoryRetryAtBySession.delete(sessionIdToEvict);
    }
  }

  private cancelPreservedStoreCleanup(sessionId: string): void {
    const timer = this.preservedStoreCleanupTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.preservedStoreCleanupTimers.delete(sessionId);
    }
  }

  private schedulePreservedStoreCleanup(
    sessionId: string,
    store: SessionStore,
    hookOutcome?: ChatMessage
  ): void {
    const hookExpiration = hookOutcome
      ? Date.parse(hookOutcome.timestamp) + HOOK_OUTCOME_RETENTION_MS
      : Infinity;
    const nextExpiration = Math.min(
      hookExpiration,
      ...store.recentRejections.map((rejection) => rejection.expiresAt)
    );
    if (!Number.isFinite(nextExpiration)) {
      return;
    }
    const timer = setTimeout(
      () => {
        this.preservedStoreCleanupTimers.delete(sessionId);
        if (this.stores.get(sessionId) !== store) {
          if (this.preservationOnlyStores.get(sessionId) === store) {
            this.preservationOnlyStores.delete(sessionId);
          }
          return;
        }

        const now = Date.now();
        const preservationOnly = this.preservationOnlyStores.get(sessionId) === store;
        const pendingHook = preservationOnly && hookExpiration > now ? hookOutcome : undefined;
        if (preservationOnly && hookOutcome && !pendingHook) {
          removeTranscriptMessageById(store, hookOutcome.id);
        }
        store.recentRejections = store.recentRejections.filter(
          (rejection) => rejection.expiresAt > now
        );
        this.schedulePreservedStoreCleanup(sessionId, store, pendingHook);
        if (
          preservationOnly &&
          store.recentRejections.length === 0 &&
          store.transcript.length === 0
        ) {
          this.preservationOnlyStores.delete(sessionId);
          this.stores.delete(sessionId);
        }
      },
      Math.max(0, nextExpiration - Date.now())
    );
    timer.unref();
    this.preservedStoreCleanupTimers.set(sessionId, timer);
  }
}
