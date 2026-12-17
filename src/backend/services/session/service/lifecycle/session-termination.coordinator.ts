import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createLogger } from '@/backend/services/logger.service';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import type { SessionLifecycleWorkspaceBridge } from '@/backend/services/session/service/bridges';
import type { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import { sessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import { withEventEvidenceDeadline } from '@/backend/services/session/service/event-agent/event-evidence-deadline';
import type { EventSessionAuthority } from '@/backend/services/session/service/event-agent/event-session-authority';
import type { AcpEventProcessor } from '@/backend/services/session/service/events/acp-event-processor';
import { acpTraceLogger } from '@/backend/services/session/service/logging/acp-trace-logger.service';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { SessionRuntimeMachine } from '@/backend/services/session/service/store/session-runtime-machine';
import {
  SessionLifecycleEventKind,
  SessionLifecycleEventReason,
  SessionStatus,
} from '@/shared/core';
import type { RuntimeStopEvidence, ExpectedEventRuntime } from '@/shared/event-agent-delivery';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import type {
  RecordLifecycleEventInput,
  SessionLifecycleEventService,
} from './session-lifecycle-event.service';
import type { SessionLifecycleGate } from './session-lifecycle-gate';
import type { SessionScope } from './session-scope';
import type { SessionWorkflowFinalizer } from './session-workflow-finalizer';
import type { SessionPromptTurnCompletionService } from './session.prompt-turn-completion.service';
import type { SessionRetryService } from './session.retry.service';

const logger = createLogger('session');
const SHUTDOWN_LIFECYCLE_RECORD_TIMEOUT_MS = 1000;
const SHUTDOWN_SESSION_STOP_MESSAGE = 'Session stopped by the system.';

export type SessionStopReason =
  | 'USER_STOP'
  | 'SESSION_CLOSED'
  | 'WORKSPACE_ARCHIVED'
  | 'SYSTEM_STOP';

/** What `suspendIdleSession` checks before it reserves the stop. */
export type IdleSuspendChecks = {
  stillIdle: () => Promise<boolean>;
  quiescentNow: () => boolean;
};

export type StopSessionOptions = {
  cleanupTransientRatchetSession?: boolean;
  recordLifecycleEvent?: boolean;
  reason?: SessionStopReason;
};

type StopLifecycleEventOutcome = {
  persisted: boolean;
  input?: RecordLifecycleEventInput;
};

const SESSION_STOP_MESSAGES: Record<SessionStopReason, string> = {
  USER_STOP: 'Session stopped by you.',
  SESSION_CLOSED: 'Session closed by you.',
  WORKSPACE_ARCHIVED: 'Session stopped because the workspace was archived.',
  SYSTEM_STOP: 'Session stopped by the system.',
};

export type SessionTerminationCoordinatorDependencies = {
  stopPrompts?: (
    sessionId: string,
    reason: 'stop' | 'delete' | 'archive'
  ) => Promise<(quiescent?: boolean) => Promise<void>>;
  eventAuthority?: EventSessionAuthority;
  repository: Pick<
    SessionRepository,
    'getSessionById' | 'getSessionsByWorkspaceId' | 'updateSessionIfStatus'
  >;
  retryService: Pick<SessionRetryService, 'run'>;
  runtimeManager: Pick<
    AcpRuntimeManager,
    | 'isSessionRunning'
    | 'isBrowseOnlySession'
    | 'hasClientCreationOperation'
    | 'stopAndQuiesce'
    | 'beginShutdown'
    | 'stopAllClients'
  > &
    Partial<Pick<AcpRuntimeManager, 'stopAndQuiesceObserved' | 'getRuntimeStopSource'>>;
  sessionDomainService: Pick<SessionDomainService, 'clearQueuedWork' | 'setRuntimeSnapshot'>;
  acpEventProcessor: Pick<
    AcpEventProcessor,
    'finalizeOrphanedToolCalls' | 'clearPendingToolCalls' | 'getWorkspaceId'
  >;
  promptTurnCompletionService: Pick<SessionPromptTurnCompletionService, 'clearAll'>;
  /** Owns per-session disposers; stop runs every stage in order. */
  scope: Pick<SessionScope, 'beginTeardown' | 'quiesce' | 'settle' | 'completeStop'>;
  lifecycleEventService: Pick<SessionLifecycleEventService, 'record'>;
  lifecycleGate: Pick<SessionLifecycleGate, 'reserveStop' | 'reserveShutdown' | 'releaseShutdown'>;
  workflowFinalizer: Pick<
    SessionWorkflowFinalizer,
    'finalizeDeliberateStop' | 'clearInactiveSession'
  >;
  getRuntimeSnapshot: (sessionId: string) => SessionRuntimeState;
};

export class SessionTerminationCoordinator {
  private workspaceBridge: Pick<SessionLifecycleWorkspaceBridge, 'markSessionIdle'> | null = null;

  private readonly idleSuspensions = new Map<string, { handoff?: () => Promise<void> }>();
  private readonly stopLifecycleEvents = new Map<string, Promise<StopLifecycleEventOutcome>>();

  constructor(private readonly dependencies: SessionTerminationCoordinatorDependencies) {}

  configure(bridges: {
    workspace: Pick<SessionLifecycleWorkspaceBridge, 'markSessionIdle'>;
  }): void {
    this.workspaceBridge = bridges.workspace;
  }

  async stopSession(sessionId: string, options?: StopSessionOptions): Promise<void> {
    const stopReservation = this.dependencies.lifecycleGate.reserveStop(sessionId);
    if (!stopReservation) {
      const explicit = options?.reason && options.reason !== 'SYSTEM_STOP';
      const suspension = this.idleSuspensions.get(sessionId);
      if (explicit && suspension && !suspension.handoff) {
        // Register synchronously. Idle suspension preserves queued work and its
        // caller can wake dispatch immediately after it returns.
        return new Promise<void>((resolve, reject) => {
          suspension.handoff = () => this.stopSession(sessionId, options).then(resolve, reject);
        });
      }
      if (await this.dependencies.eventAuthority?.isOwned(sessionId)) {
        throw new Error('Event stop confirmation is pending');
      }
      if (explicit) {
        throw new Error('Another stop is in progress. Retry after it finishes.');
      }
      logger.debug('Session stop already in progress', { sessionId });
      return;
    }

    let completeEvent!: (outcome: StopLifecycleEventOutcome) => void;
    const eventOutcome = new Promise<StopLifecycleEventOutcome>((resolve) => {
      completeEvent = resolve;
    });
    if (options?.recordLifecycleEvent !== false) {
      this.stopLifecycleEvents.set(sessionId, eventOutcome);
    }
    const stopInvocationId = randomUUID();
    let failure: unknown;
    let finish: ((quiescent?: boolean) => Promise<void>) | undefined;
    try {
      if (options?.reason && options.reason !== 'SYSTEM_STOP' && this.dependencies.stopPrompts) {
        const reason =
          options.reason === 'USER_STOP'
            ? 'stop'
            : options.reason === 'WORKSPACE_ARCHIVED'
              ? 'archive'
              : 'delete';
        try {
          finish = await this.dependencies.stopPrompts(sessionId, reason);
        } catch (error) {
          failure = error;
        }
      }
      if (options?.reason === 'USER_STOP') {
        try {
          await sessionBackgroundDeliveryService.userStop(sessionId);
        } catch (error) {
          logger.warn('Failed to pause PR delivery before user stop', { sessionId, error });
        }
      }
      try {
        await this.stopSessionWithBarrier(sessionId, stopInvocationId, completeEvent, options);
      } catch (error) {
        await finish?.(false);
        throw error;
      }
      if (failure) {
        throw failure;
      }
      await finish?.();
    } finally {
      completeEvent({ persisted: false });
      this.stopLifecycleEvents.delete(sessionId);
      // Every stop path (WebSocket, tRPC, admin, orchestration) ends here, so a
      // never-settling turn cannot strand dispatch claims or retry timers.
      this.dependencies.scope.completeStop(sessionId);
      stopReservation.release();
    }
  }

  /**
   * Stop an idle session's runtime so its processes free their memory, keeping
   * what a user's stop discards or announces: the message queue, PR delivery,
   * a ratchet session and the transcript stay, and no lifecycle row is
   * written. The next message starts the runtime again and reloads the
   * conversation. Returns whether it stopped.
   *
   * Every check runs before the stop reservation, because reserving advances
   * the stop generation and ends with `completeStop`, which would cut short
   * work already in flight even if the suspend then declined: `stillIdle` (it
   * may await) first, then `quiescentNow` in the same tick as the reservation,
   * so nothing starts between them and the reservation fences anything later.
   * The caller dispatches anything queued while the reservation was held.
   */
  async suspendIdleSession(sessionId: string, checks: IdleSuspendChecks): Promise<boolean> {
    if (!(await checks.stillIdle()) || !checks.quiescentNow()) {
      return false;
    }
    const reservation = this.dependencies.lifecycleGate.reserveStop(sessionId);
    if (!reservation) {
      return false;
    }
    const suspension: { handoff?: () => Promise<void> } = {};
    this.idleSuspensions.set(sessionId, suspension);
    try {
      const workspaceId =
        this.dependencies.acpEventProcessor.getWorkspaceId(sessionId) ??
        (await this.loadSessionForStop(sessionId))?.workspaceId;
      this.dependencies.scope.beginTeardown(sessionId, 'stop');
      this.dependencies.sessionDomainService.setRuntimeSnapshot(
        sessionId,
        SessionRuntimeMachine.stopRequested(this.dependencies.getRuntimeSnapshot(sessionId))
      );
      this.dependencies.scope.quiesce(sessionId);
      try {
        await this.dependencies.runtimeManager.stopAndQuiesce(sessionId);
      } catch (error) {
        logger.warn('Error stopping an idle ACP session runtime; continuing cleanup', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.finalizeOrphanedToolCalls(sessionId, 'idle_suspend');
        await this.updateStoppedSessionState(sessionId);
        this.dependencies.sessionDomainService.setRuntimeSnapshot(
          sessionId,
          SessionRuntimeMachine.idle('stopped')
        );
        this.markWorkspaceSessionIdleOnStop(workspaceId, sessionId);
        this.dependencies.scope.settle(sessionId, 'stop');
      }
      logger.info('Idle ACP session suspended', { sessionId });
      return true;
    } finally {
      this.dependencies.scope.completeStop(sessionId);
      this.idleSuspensions.delete(sessionId);
      reservation.release();
      await suspension.handoff?.();
    }
  }

  async stopWorkspaceSessions(
    workspaceId: string,
    options?: { reason?: SessionStopReason }
  ): Promise<void> {
    const sessions = await this.dependencies.repository.getSessionsByWorkspaceId(workspaceId);
    const stopErrors: unknown[] = [];

    for (const session of sessions) {
      try {
        const stopOptions = await this.workspaceStopOptions(
          session,
          options?.reason ?? 'SYSTEM_STOP'
        );
        if (!stopOptions && options?.reason === 'WORKSPACE_ARCHIVED') {
          const finish = await this.dependencies.stopPrompts?.(session.id, 'archive');
          await finish?.();
        }
        if (!stopOptions) {
          continue;
        }
        await this.stopSession(session.id, stopOptions);
      } catch (error) {
        logger.error('Failed to stop workspace session', {
          sessionId: session.id,
          workspaceId,
          error: error instanceof Error ? error.message : String(error),
        });
        stopErrors.push(error);
      }
    }

    if (stopErrors.length > 0) {
      throw new Error(
        `Failed to stop ${stopErrors.length} workspace session${stopErrors.length === 1 ? '' : 's'}`
      );
    }

    logger.info('Stopped all workspace sessions', { workspaceId, count: sessions.length });
  }

  async stopAllClients(timeoutMs = 5000): Promise<void> {
    this.dependencies.promptTurnCompletionService.clearAll();
    const shutdownSessionIds = this.dependencies.runtimeManager.beginShutdown();
    const activeShutdownSessionIds = shutdownSessionIds.filter(
      (sessionId) => !this.dependencies.runtimeManager.isBrowseOnlySession(sessionId)
    );
    this.dependencies.lifecycleGate.reserveShutdown(activeShutdownSessionIds);

    try {
      const eventErrors: unknown[] = [];
      for (const id of activeShutdownSessionIds) {
        try {
          await this.stopEventRuntime(id, 'SHUTDOWN');
        } catch (error) {
          eventErrors.push(error);
        }
      }
      await withEventEvidenceDeadline(
        this.dependencies.eventAuthority?.drain() ?? Promise.resolve(),
        () => this.dependencies.eventAuthority?.close?.()
      );
      if (eventErrors.length) {
        throw eventErrors[0];
      }
      await this.recordShutdownLifecycleEvents(activeShutdownSessionIds);
    } finally {
      try {
        await this.stopRuntimeClients(timeoutMs);
      } finally {
        for (const sessionId of activeShutdownSessionIds) {
          this.dependencies.lifecycleGate.releaseShutdown(sessionId);
        }
      }
    }
  }

  private async stopRuntimeClients(timeoutMs: number): Promise<void> {
    try {
      await this.dependencies.runtimeManager.stopAllClients(timeoutMs);
    } catch (error) {
      logger.error('Failed to stop ACP clients during shutdown', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async stopSessionWithBarrier(
    sessionId: string,
    stopInvocationId: string,
    completeEvent: (outcome: StopLifecycleEventOutcome) => void,
    options?: StopSessionOptions
  ): Promise<void> {
    this.dependencies.scope.beginTeardown(sessionId, 'stop');
    this.dependencies.sessionDomainService.clearQueuedWork(sessionId, { emitSnapshot: true });
    const session = await this.loadSessionForStop(sessionId);
    const workspaceId =
      session?.workspaceId ?? this.dependencies.acpEventProcessor.getWorkspaceId(sessionId);
    const reason = options?.reason ?? 'SYSTEM_STOP';
    const eventStopped = await this.stopEventRuntime(sessionId, reason);

    if (workspaceId && options?.recordLifecycleEvent !== false) {
      const input: RecordLifecycleEventInput = {
        workspaceId,
        sessionId,
        kind: SessionLifecycleEventKind.SESSION_STOPPED,
        reason,
        message: SESSION_STOP_MESSAGES[reason],
        dedupeKey: `session-stop:${stopInvocationId}`,
      };
      const event = await this.dependencies.lifecycleEventService.record(input);
      completeEvent({ persisted: event !== null, input });
    } else {
      completeEvent({ persisted: false });
    }

    this.dependencies.sessionDomainService.setRuntimeSnapshot(
      sessionId,
      SessionRuntimeMachine.stopRequested(this.dependencies.getRuntimeSnapshot(sessionId))
    );

    this.dependencies.scope.quiesce(sessionId);

    let stopClientFailed = false;
    try {
      if (!eventStopped) {
        await this.dependencies.runtimeManager.stopAndQuiesce(sessionId);
      }
    } catch (error) {
      stopClientFailed = true;
      logger.warn('Error stopping ACP session runtime; continuing cleanup', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.finalizeOrphanedToolCalls(sessionId, 'session_stop');
      await this.updateStoppedSessionState(sessionId);
      this.dependencies.sessionDomainService.setRuntimeSnapshot(
        sessionId,
        SessionRuntimeMachine.idle('stopped')
      );
      this.markWorkspaceSessionIdleOnStop(workspaceId, sessionId);
      this.dependencies.scope.settle(sessionId, 'stop');

      if (!stopClientFailed) {
        const shouldCleanupTransientRatchetSession =
          options?.cleanupTransientRatchetSession ?? true;
        await this.dependencies.workflowFinalizer.finalizeDeliberateStop({
          session,
          sessionId,
          cleanupTransientRatchetSession: shouldCleanupTransientRatchetSession,
        });
      }

      // The explicit stop reservation still owns this session. Drain input that
      // arrived while physical termination and finalization were awaited.
      this.dependencies.sessionDomainService.clearQueuedWork(sessionId, { emitSnapshot: true });
      try {
        this.dependencies.workflowFinalizer.clearInactiveSession(sessionId, 'manual_stop');
        logger.info('ACP session stopped', {
          sessionId,
          ...(stopClientFailed ? { runtimeStopFailed: true } : {}),
        });
      } finally {
        acpTraceLogger.closeSession(sessionId);
      }
    }
    // Archive retains its durable hold even if the runtime is still alive.
    // Unarchiving cannot resume prompts until runtime ownership is verified.
    if (
      stopClientFailed &&
      (options?.reason === 'USER_STOP' || options?.reason === 'SESSION_CLOSED')
    ) {
      throw new Error('Session runtime termination is unconfirmed');
    }
  }

  private async isEventOwnedForStop(
    sessionId: string,
    authority: EventSessionAuthority,
    allowPhysicalFallback: boolean
  ): Promise<boolean> {
    try {
      return await withEventEvidenceDeadline(authority.isOwned(sessionId));
    } catch (error) {
      if (!allowPhysicalFallback) {
        throw error;
      }
      authority.invalidate(sessionId);
      // The supervisor retains live group ownership independently of the database.
      // Failure still rejects the stop: physical cleanup cannot manufacture durable proof.
      await withEventEvidenceDeadline(this.dependencies.runtimeManager.stopAndQuiesce(sessionId));
      throw error;
    }
  }

  private stopEventRuntime(
    sessionId: string,
    cause: RuntimeStopEvidence['cause']
  ): Promise<boolean> {
    const cancellation = new AbortController();
    return withEventEvidenceDeadline(
      this.performEventStop(sessionId, cause, cancellation.signal),
      () => cancellation.abort(),
      10_000
    ).then((evidence) => {
      if (!evidence) {
        return false;
      }
      if (evidence.status !== 'LOCAL_RUNTIME_GROUP_STOPPED') {
        throw new Error('Event runtime termination is unconfirmed');
      }
      return true;
    });
  }

  /** Targeted initial-task interruption; never clears human queues or closes global authority. */
  async interruptEventInitial(
    sessionId: string,
    cause: RuntimeStopEvidence['cause'],
    expected?: ExpectedEventRuntime,
    assertInitialCurrent?: () => void
  ): Promise<RuntimeStopEvidence> {
    assertInitialCurrent?.();
    this.assertExpectedRuntime(sessionId, expected);
    const reservation = this.dependencies.lifecycleGate.reserveStop(sessionId);
    if (!reservation) {
      throw new Error('Event stop confirmation is pending');
    }
    const cancellation = new AbortController();
    try {
      const evidence = await withEventEvidenceDeadline(
        this.performEventStop(
          sessionId,
          cause,
          cancellation.signal,
          expected,
          false,
          assertInitialCurrent
        ),
        () => cancellation.abort(),
        10_000
      );
      if (!evidence) {
        throw new Error('Event initial session ownership is unavailable');
      }
      return evidence;
    } finally {
      reservation.release();
    }
  }

  private async performEventStop(
    sessionId: string,
    cause: RuntimeStopEvidence['cause'],
    signal: AbortSignal,
    expected?: ExpectedEventRuntime,
    allowPhysicalFallback = true,
    assertInitialCurrent?: () => void
  ): Promise<RuntimeStopEvidence | null> {
    assertInitialCurrent?.();
    const authority = this.dependencies.eventAuthority;
    if (!(
      authority && (await this.isEventOwnedForStop(sessionId, authority, allowPhysicalFallback))
    )) {
      return null;
    }
    signal.throwIfAborted();
    assertInitialCurrent?.();
    const fence = await withEventEvidenceDeadline(authority.read(sessionId)).catch((error) => {
      if (!allowPhysicalFallback) {
        throw error;
      }
      return null;
    });
    signal.throwIfAborted();
    assertInitialCurrent?.();
    this.assertExpectedRuntime(sessionId, expected);
    if (
      expected &&
      !(
        isDeepStrictEqual(fence?.attempt, expected.attempt) &&
        isDeepStrictEqual(fence?.evidence?.source, expected.source)
      )
    ) {
      throw new Error('Event stop attempt changed');
    }
    authority.invalidate(sessionId);
    const unknown: RuntimeStopEvidence = {
      version: 1,
      cause,
      source: null,
      status: 'UNKNOWN',
      observedAt: new Date().toISOString(),
    };
    const evidence = this.dependencies.runtimeManager.stopAndQuiesceObserved
      ? await withEventEvidenceDeadline(
          this.dependencies.runtimeManager.stopAndQuiesceObserved(
            sessionId,
            cause,
            expected?.source ?? (fence?.state === 'FINISHED' ? undefined : fence?.evidence?.source)
          )
        ).catch(() => {
          logger.warn('Event physical stop failed; termination remains unconfirmed', { sessionId });
          return unknown;
        })
      : unknown;
    signal.throwIfAborted();
    assertInitialCurrent?.();
    expected?.assertCurrent();
    if (assertInitialCurrent) {
      await authority.recordStop(
        sessionId,
        { ...evidence, cause },
        signal,
        expected,
        assertInitialCurrent
      );
    } else if (expected) {
      await authority.recordStop(sessionId, { ...evidence, cause }, signal, expected);
    } else {
      await authority.recordStop(sessionId, { ...evidence, cause }, signal);
    }
    return evidence;
  }

  private assertExpectedRuntime(sessionId: string, expected?: ExpectedEventRuntime): void {
    if (!expected) {
      return;
    }
    expected.assertCurrent();
    if (
      expected.attempt.sessionId !== sessionId ||
      !isDeepStrictEqual(
        this.dependencies.runtimeManager.getRuntimeStopSource?.(sessionId),
        expected.source
      )
    ) {
      throw new Error('Event stop source changed or is unavailable');
    }
  }

  private async workspaceStopOptions(
    session: { id: string; status: SessionStatus },
    reason: SessionStopReason
  ): Promise<StopSessionOptions | null> {
    const options = this.getWorkspaceSessionStopOptions(session, reason);
    if (options) {
      return options;
    }
    try {
      return (await withEventEvidenceDeadline(
        this.dependencies.eventAuthority?.isOwned(session.id) ?? Promise.resolve(false)
      ))
        ? { reason }
        : null;
    } catch (error) {
      // Retain lookup uncertainty even if a later read recovers, while attempting owned cleanup.
      this.dependencies.eventAuthority?.invalidate(session.id);
      await withEventEvidenceDeadline(
        this.dependencies.runtimeManager.stopAndQuiesce(session.id)
      ).catch(() => {
        logger.warn('Physical runtime cleanup failed after ownership lookup failure', {
          sessionId: session.id,
        });
      });
      throw error;
    }
  }

  private getWorkspaceSessionStopOptions(
    session: { id: string; status: SessionStatus },
    reason: SessionStopReason
  ): StopSessionOptions | null {
    const browseOnlyClient = this.dependencies.runtimeManager.isBrowseOnlySession(session.id);
    const activeClient = this.dependencies.runtimeManager.isSessionRunning(session.id);
    const creationOperation = this.dependencies.runtimeManager.hasClientCreationOperation(
      session.id
    );
    if (!(
      session.status === SessionStatus.RUNNING ||
      activeClient ||
      browseOnlyClient ||
      creationOperation
    )) {
      return null;
    }
    return {
      reason,
      ...(browseOnlyClient && !activeClient ? { recordLifecycleEvent: false } : {}),
    };
  }

  private finalizeOrphanedToolCalls(sessionId: string, reason: string): void {
    try {
      this.dependencies.acpEventProcessor.finalizeOrphanedToolCalls(sessionId, reason);
    } catch (error) {
      logger.warn('Failed finalizing orphaned ACP tool calls', {
        sessionId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
      this.dependencies.acpEventProcessor.clearPendingToolCalls(sessionId);
    }
  }

  private markWorkspaceSessionIdleOnStop(workspaceId: string | undefined, sessionId: string): void {
    if (!(workspaceId && this.workspaceBridge)) {
      return;
    }

    try {
      this.workspaceBridge.markSessionIdle(workspaceId, sessionId);
    } catch (error) {
      logger.warn('Failed to mark workspace session idle during stop', {
        sessionId,
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadSessionForStop(sessionId: string): Promise<AgentSessionRecord | null> {
    try {
      return await this.dependencies.retryService.run(
        () => this.dependencies.repository.getSessionById(sessionId),
        {
          attempts: 2,
          operationName: 'loadSessionForStop',
          context: { sessionId },
        }
      );
    } catch (error) {
      logger.warn('Failed to load session before stop; continuing with process shutdown', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async recordShutdownLifecycleEvent(sessionId: string): Promise<void> {
    const stopOutcome = await this.stopLifecycleEvents.get(sessionId);
    if (stopOutcome?.persisted) {
      return;
    }
    if (stopOutcome?.input) {
      await this.dependencies.lifecycleEventService.record(stopOutcome.input);
      return;
    }
    const session = await this.loadSessionForStop(sessionId);
    const workspaceId =
      session?.workspaceId ?? this.dependencies.acpEventProcessor.getWorkspaceId(sessionId);
    if (!workspaceId) {
      logger.warn('Skipped shutdown lifecycle event without workspace owner', { sessionId });
      return;
    }
    await this.dependencies.lifecycleEventService.record({
      workspaceId,
      sessionId,
      kind: SessionLifecycleEventKind.SESSION_STOPPED,
      reason: SessionLifecycleEventReason.SYSTEM_STOP,
      message: SHUTDOWN_SESSION_STOP_MESSAGE,
      dedupeKey: `session-stop:${randomUUID()}`,
    });
  }

  private async recordShutdownLifecycleEvents(sessionIds: string[]): Promise<void> {
    const resultsPromise = Promise.allSettled(
      sessionIds.map((sessionId) => this.recordShutdownLifecycleEvent(sessionId))
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const results = await Promise.race([
      resultsPromise,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), SHUTDOWN_LIFECYCLE_RECORD_TIMEOUT_MS);
      }),
    ]);
    if (timeout) {
      clearTimeout(timeout);
    }
    if (results === null) {
      logger.warn('Timed out recording shutdown lifecycle events; continuing shutdown', {
        timeoutMs: SHUTDOWN_LIFECYCLE_RECORD_TIMEOUT_MS,
      });
      return;
    }
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') {
        logger.warn('Failed recording shutdown lifecycle event; continuing shutdown', {
          sessionId: sessionIds[index],
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }
  }

  private async updateStoppedSessionState(sessionId: string): Promise<void> {
    try {
      await this.dependencies.retryService.run(
        () =>
          this.dependencies.repository.updateSessionIfStatus(
            sessionId,
            { status: SessionStatus.IDLE },
            [SessionStatus.RUNNING]
          ),
        {
          attempts: 2,
          operationName: 'updateStoppedSessionState',
          context: { sessionId },
        }
      );
    } catch (error) {
      logger.warn('Failed to update session state during stop; continuing cleanup', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
