import { createLogger } from '@/backend/services/logger.service';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import type {
  AcpRuntimeErrorEvent,
  AcpRuntimeEventHandlers,
  AcpRuntimeExitEvent,
} from '@/backend/services/session/service/acp';
import type { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import { sessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import type { EventSessionAuthority } from '@/backend/services/session/service/event-agent/event-session-authority';
import type { AcpEventProcessor } from '@/backend/services/session/service/events/acp-event-processor';
import { acpTraceLogger } from '@/backend/services/session/service/logging/acp-trace-logger.service';
import { sessionErrorMetadata } from '@/backend/services/session/service/logging/session-log-metadata';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import {
  SessionLifecycleEventKind,
  SessionLifecycleEventReason,
  SessionStatus,
} from '@/shared/core';
import type { SessionLifecycleEventService } from './session-lifecycle-event.service';
import type { SessionLifecycleGate } from './session-lifecycle-gate';
import type { SessionProviderIdentityService } from './session-provider-identity.service';
import type { SessionScope } from './session-scope';
import type { SessionWorkflowFinalizer } from './session-workflow-finalizer';

const logger = createLogger('session');

type RuntimeExitCoordinatorDependencies = {
  eventAuthority?: EventSessionAuthority;
  providerIdentityService: Pick<SessionProviderIdentityService, 'reconcile'>;
  repository: Pick<SessionRepository, 'getSessionById' | 'updateSession'>;
  sessionDomainService: Pick<SessionDomainService, 'markError' | 'markProcessExit'>;
  acpEventProcessor: Pick<
    AcpEventProcessor,
    | 'createRuntimeEventHandler'
    | 'clearSessionState'
    | 'clearStreamingState'
    | 'finalizeOrphanedToolCalls'
    | 'clearPendingToolCalls'
    | 'handleAcpLog'
  >;
  lifecycleEventService: Pick<SessionLifecycleEventService, 'record'>;
  lifecycleGate: Pick<
    SessionLifecycleGate,
    'isSessionStopping' | 'isStopReserved' | 'isBulkShutdownReserved' | 'releaseShutdown'
  >;
  workflowFinalizer: Pick<SessionWorkflowFinalizer, 'finalizeRuntimeExit' | 'clearInactiveSession'>;
  /** Owns per-session disposers; runtime exit runs the teardown and settle stages. */
  scope: Pick<SessionScope, 'beginTeardown' | 'settle'>;
};

function getPersistedStatusForExitCode(exitCode: number | null): SessionStatus {
  return exitCode === 0 ? SessionStatus.COMPLETED : SessionStatus.FAILED;
}

export class SessionRuntimeExitCoordinator {
  constructor(private readonly dependencies: RuntimeExitCoordinatorDependencies) {}

  createHandlers(input: {
    sessionId: string;
    persistProviderSessionId: boolean;
  }): AcpRuntimeEventHandlers {
    const runtimeEventHandler = this.dependencies.acpEventProcessor.createRuntimeEventHandler(
      input.sessionId
    );

    return {
      ...runtimeEventHandler,
      ...(input.persistProviderSessionId
        ? {
            onSessionId: this.createProviderSessionIdHandler(),
            onProviderIdentityRollover: (event) => {
              // Buffered output belongs to the old identity; write it before the reset archives it.
              this.dependencies.acpEventProcessor.clearStreamingState(event.sessionId);
              return this.dependencies.providerIdentityService.reconcile(event);
            },
          }
        : {}),
      onRuntimeExit: (event) => this.handleExit(event),
      onRuntimeError: (event) => {
        this.handleRuntimeError(event);
      },
      onAcpLog: (sessionId, payload) => {
        this.dependencies.acpEventProcessor.handleAcpLog(sessionId, payload);
      },
    };
  }

  async handleExit(event: AcpRuntimeExitEvent): Promise<void> {
    try {
      const stopWillPersistIdle = this.dependencies.lifecycleGate.isStopReserved(event.sessionId);
      const bulkShutdownReserved = this.dependencies.lifecycleGate.isBulkShutdownReserved(
        event.sessionId
      );
      const deliberate =
        event.managed || this.dependencies.lifecycleGate.isSessionStopping(event.sessionId);
      this.dependencies.lifecycleGate.releaseShutdown(event.sessionId);
      if (event.purpose === 'browse') {
        this.dependencies.acpEventProcessor.clearSessionState(event.sessionId);
        return;
      }
      if (!deliberate) {
        await this.dependencies.eventAuthority
          ?.observeUnexpectedExit(event.sessionId, event.incarnationId)
          .catch(() => {
            logger.warn('Unexpected-exit evidence persistence failed', {
              sessionId: event.sessionId,
            });
          });
      }
      if (!deliberate && event.exitCode !== 0) {
        try {
          await sessionBackgroundDeliveryService.runtimeFailure(event.sessionId);
        } catch (error) {
          logger.warn('Failed to fence PR delivery on runtime failure', {
            sessionId: event.sessionId,
            error,
          });
        }
      }
      this.prepareRuntimeExit(event.sessionId, event.exitCode);
      await this.handleActiveExit(event, deliberate, stopWillPersistIdle, bulkShutdownReserved);
    } finally {
      if (event.purpose === 'browse') {
        acpTraceLogger.closeSession(event.sessionId);
      } else {
        try {
          this.dependencies.workflowFinalizer.clearInactiveSession(event.sessionId, 'runtime_exit');
        } finally {
          acpTraceLogger.closeSession(event.sessionId);
        }
      }
    }
  }

  private createProviderSessionIdHandler(): NonNullable<AcpRuntimeEventHandlers['onSessionId']> {
    return async (sessionId, providerSessionId) => {
      try {
        await this.dependencies.repository.updateSession(sessionId, { providerSessionId });
        acpTraceLogger.log(sessionId, 'runtime_metadata', {
          type: 'provider_session_id',
          providerSessionId,
        });
        logger.debug('Updated session with ACP providerSessionId', {
          sessionId,
          providerSessionId,
        });
      } catch (error) {
        logger.warn('Failed to update session with ACP providerSessionId', {
          sessionId,
          providerSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    };
  }

  private handleRuntimeError(event: AcpRuntimeErrorEvent): void {
    const diagnostic = sessionErrorMetadata(event.error);
    acpTraceLogger.log(event.sessionId, 'runtime_error', diagnostic);
    if (event.purpose !== 'browse') {
      this.dependencies.sessionDomainService.markError(event.sessionId, event.error.message);
    }
    logger.error('ACP client error', {
      sessionId: event.sessionId,
      ...diagnostic,
    });
  }

  private async handleActiveExit(
    event: AcpRuntimeExitEvent,
    deliberate: boolean,
    stopWillPersistIdle: boolean,
    bulkShutdownReserved: boolean
  ): Promise<void> {
    try {
      this.dependencies.sessionDomainService.markProcessExit(
        event.sessionId,
        event.exitCode,
        ...(deliberate
          ? [
              {
                preserveQueuedInput: true,
                expectedExit: stopWillPersistIdle || bulkShutdownReserved,
              },
            ]
          : [])
      );
      const session = await this.dependencies.repository.getSessionById(event.sessionId);
      if (!session) {
        logger.warn('Failed to find ACP session on exit', { sessionId: event.sessionId });
        return;
      }

      if (!stopWillPersistIdle) {
        await this.updatePersistedStatus(event, bulkShutdownReserved);
      }
      try {
        await this.recordUnexpectedExitIfNeeded(session, event, deliberate);
      } catch (error) {
        logger.warn('Failed recording unexpected ACP session exit', {
          sessionId: event.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await this.dependencies.workflowFinalizer.finalizeRuntimeExit({
        session,
        sessionId: event.sessionId,
      });
    } catch (error) {
      logger.warn('Failed to process ACP session exit', {
        sessionId: event.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private prepareRuntimeExit(sessionId: string, exitCode: number | null): void {
    this.dependencies.scope.beginTeardown(sessionId, 'exit');
    this.finalizeOrphanedToolCalls(sessionId);
    this.dependencies.scope.settle(sessionId, 'exit');
    acpTraceLogger.log(sessionId, 'runtime_exit', { exitCode });
  }

  private finalizeOrphanedToolCalls(sessionId: string): void {
    try {
      this.dependencies.acpEventProcessor.finalizeOrphanedToolCalls(sessionId, 'runtime_exit');
    } catch (error) {
      logger.warn('Failed finalizing orphaned ACP tool calls', {
        sessionId,
        reason: 'runtime_exit',
        error: error instanceof Error ? error.message : String(error),
      });
      this.dependencies.acpEventProcessor.clearPendingToolCalls(sessionId);
    }
  }

  private async updatePersistedStatus(
    event: AcpRuntimeExitEvent,
    bulkShutdownReserved: boolean
  ): Promise<void> {
    const persistedStatus = bulkShutdownReserved
      ? SessionStatus.IDLE
      : getPersistedStatusForExitCode(event.exitCode);
    try {
      await this.dependencies.repository.updateSession(event.sessionId, {
        status: persistedStatus,
      });
      logger.debug('Updated ACP session status on exit', {
        sessionId: event.sessionId,
        exitCode: event.exitCode,
        status: persistedStatus,
      });
    } catch (error) {
      logger.warn('Failed to update ACP session status on exit', {
        sessionId: event.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async recordUnexpectedExitIfNeeded(
    session: AgentSessionRecord,
    event: AcpRuntimeExitEvent,
    deliberate: boolean
  ): Promise<void> {
    if (deliberate || event.exitCode === 0) {
      return;
    }

    await this.dependencies.lifecycleEventService.record({
      workspaceId: session.workspaceId,
      sessionId: event.sessionId,
      kind: SessionLifecycleEventKind.SESSION_STOPPED,
      reason: SessionLifecycleEventReason.UNEXPECTED_EXIT,
      message:
        event.exitCode === null
          ? 'Session stopped: agent process exited unexpectedly.'
          : `Session stopped: agent process exited unexpectedly (code ${event.exitCode}).`,
      dedupeKey: `process-exit:${event.incarnationId}:${event.exitCode ?? 'signal'}`,
    });
  }
}
