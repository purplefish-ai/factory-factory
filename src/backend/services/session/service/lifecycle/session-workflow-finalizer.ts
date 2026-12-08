import { createLogger } from '@/backend/services/logger.service';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import type { PersistClosedSessionInput } from '@/backend/services/session/service/archive/closed-session-persistence.service';
import type {
  SessionArchiveTranscriptBridge,
  SessionLifecycleWorkspaceBridge,
} from '@/backend/services/session/service/bridges';
import { getProviderHistorySessionId } from '@/backend/services/session/service/data/session-provider-history-hydrator';
import type { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import { schedulePRDiscovery } from '@/backend/services/session/service/delivery/session-pr-discovery.service';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { isLocalTranscriptMessage } from '@/backend/services/session/service/store/session-local-transcript';
import type { SessionLifecycleEventService } from './session-lifecycle-event.service';

const logger = createLogger('session-workflow-finalizer');

type HydrateProviderHistory = (
  sessionId: string,
  session: AgentSessionRecord & { workspace: { worktreePath: string | null } }
) => Promise<void>;

type WorkflowFinalizerDependencies = {
  repository: Pick<
    SessionRepository,
    'getSessionById' | 'deleteSession' | 'recoverStaleRunningSessions'
  >;
  workspaceLookup: {
    findById(workspaceId: string): Promise<{ worktreePath: string | null } | null>;
  };
  sessionDomainService: Pick<
    SessionDomainService,
    'clearSession' | 'getTranscriptSnapshot' | 'getHistoryHydrationSource' | 'getQueueLength'
  >;
  closedSessionPersistenceService: {
    persistClosedSession(input: PersistClosedSessionInput): Promise<void>;
  };
  lifecycleEventService: Pick<SessionLifecycleEventService, 'hydrate'>;
  hydrateProviderHistory: HydrateProviderHistory;
  runtimeManager: Pick<AcpRuntimeManager, 'isSessionRunning' | 'hasObservedEmptyProviderSession'>;
  countViewers(sessionId: string): number;
};

export class SessionWorkflowFinalizer {
  private workspaceBridge: SessionLifecycleWorkspaceBridge | null = null;
  private archiveTranscriptBridge: SessionArchiveTranscriptBridge | null = null;
  private readonly persistedTransientSessionIds = new Set<string>();
  private readonly transientSessionPersistenceOperations = new Map<string, Promise<void>>();

  constructor(private readonly dependencies: WorkflowFinalizerDependencies) {}

  configure(bridges: {
    workspace: SessionLifecycleWorkspaceBridge;
    archiveTranscript?: SessionArchiveTranscriptBridge;
  }): void {
    this.workspaceBridge = bridges.workspace;
    this.archiveTranscriptBridge = bridges.archiveTranscript ?? null;
  }

  /** A session deleted by another path no longer needs its transient archive marker. */
  forgetSession(sessionId: string): void {
    this.persistedTransientSessionIds.delete(sessionId);
  }

  async finalizeDeliberateStop(input: {
    session: AgentSessionRecord | null;
    sessionId: string;
    cleanupTransientRatchetSession: boolean;
  }): Promise<void> {
    const { session, sessionId, cleanupTransientRatchetSession } = input;
    if (session?.workflow !== 'ratchet' || !cleanupTransientRatchetSession) {
      return;
    }

    await this.cleanupTransientRatchetSession(sessionId, 'stop');
  }

  async finalizeRuntimeExit(input: {
    session: AgentSessionRecord;
    sessionId: string;
  }): Promise<void> {
    const { session, sessionId } = input;
    if (this.workspaceBridge) {
      void schedulePRDiscovery(session.workspaceId, logger, this.workspaceBridge);
    }

    if (session.workflow === 'ratchet') {
      await this.cleanupTransientRatchetSession(sessionId, 'exit');
    }
  }

  async persistClosedSession(sessionId: string): Promise<void> {
    await this.persistClosedSessionIfAvailable(sessionId);
  }

  private async persistClosedSessionIfAvailable(sessionId: string): Promise<boolean> {
    const session = await this.dependencies.repository.getSessionById(sessionId);
    if (!session) {
      logger.warn('Cannot persist closed session: session not found', { sessionId });
      return false;
    }

    const workspace = await this.dependencies.workspaceLookup.findById(session.workspaceId);
    if (!workspace?.worktreePath) {
      logger.warn('Cannot persist closed session: no worktree path', {
        sessionId,
        workspaceId: session.workspaceId,
      });
      return false;
    }

    await this.dependencies.hydrateProviderHistory(sessionId, {
      ...session,
      workspace: { worktreePath: workspace.worktreePath },
    });
    await this.dependencies.lifecycleEventService.hydrate(sessionId);
    // A closed chat may no longer have its store: rows kept outside the capsule
    // would otherwise be missing from the archive.
    await this.archiveTranscriptBridge?.hydrate(sessionId);
    const messages = this.dependencies.sessionDomainService.getTranscriptSnapshot(sessionId);
    const providerSessionId = getProviderHistorySessionId({ ...session, workspace });
    if (
      providerSessionId &&
      !messages.some((message) => !isLocalTranscriptMessage(message)) &&
      this.dependencies.sessionDomainService.getHistoryHydrationSource(sessionId) !== 'jsonl' &&
      !this.dependencies.runtimeManager.hasObservedEmptyProviderSession(
        sessionId,
        session.provider,
        providerSessionId
      )
    ) {
      throw new Error(
        'Provider history is unavailable; retry closing the session after history can be loaded.'
      );
    }

    await this.dependencies.closedSessionPersistenceService.persistClosedSession({
      sessionId,
      workspaceId: session.workspaceId,
      worktreePath: workspace.worktreePath,
      name: session.name,
      workflow: session.workflow,
      provider: session.provider,
      codexAccountId: session.codexAccountId,
      ...(session.claudeAccountId ? { claudeAccountId: session.claudeAccountId } : {}),
      ...(providerSessionId ? { providerSessionId } : {}),
      model: session.model,
      startedAt: session.createdAt,
      messages,
    });
    return true;
  }

  clearInactiveSession(sessionId: string, reason: 'manual_stop' | 'runtime_exit'): void {
    if (
      this.dependencies.runtimeManager.isSessionRunning(sessionId) ||
      this.dependencies.countViewers(sessionId) > 0 ||
      this.dependencies.sessionDomainService.getQueueLength(sessionId) > 0
    ) {
      return;
    }
    this.dependencies.sessionDomainService.clearSession(sessionId, { preserveRejections: true });
    logger.debug('Cleared inactive in-memory session state', { sessionId, reason });
  }

  recoverStaleRunningSessions(): Promise<number> {
    return this.dependencies.repository.recoverStaleRunningSessions();
  }

  private async cleanupTransientRatchetSession(
    sessionId: string,
    trigger: 'stop' | 'exit'
  ): Promise<void> {
    try {
      await this.persistTransientRatchetSessionOnce(sessionId);
    } catch (error) {
      this.logTransientSessionCleanupFailure(sessionId, trigger, error);
      return;
    }

    try {
      await this.dependencies.repository.deleteSession(sessionId);
      this.clearDeletedTransientSession(sessionId, trigger);
    } catch (error) {
      if (isMissingSessionError(error)) {
        this.clearDeletedTransientSession(sessionId, trigger);
        return;
      }
      this.logTransientSessionCleanupFailure(sessionId, trigger, error);
    }
  }

  private logTransientSessionCleanupFailure(
    sessionId: string,
    trigger: 'stop' | 'exit',
    error: unknown
  ): void {
    logger.warn('Failed persisting or deleting transient ratchet session', {
      sessionId,
      trigger,
      error: toErrorMessage(error),
    });
  }

  private clearDeletedTransientSession(sessionId: string, trigger: 'stop' | 'exit'): void {
    this.persistedTransientSessionIds.delete(sessionId);
    this.dependencies.sessionDomainService.clearSession(sessionId, { permanentlyDeleted: true });
    logger.debug('Deleted transient ratchet session', { sessionId, trigger });
  }

  private async persistTransientRatchetSessionOnce(sessionId: string): Promise<void> {
    if (this.persistedTransientSessionIds.has(sessionId)) {
      return;
    }

    let persistence = this.transientSessionPersistenceOperations.get(sessionId);
    if (!persistence) {
      persistence = this.persistClosedSessionIfAvailable(sessionId).then((persisted) => {
        if (!persisted) {
          throw new Error('Legacy session transcript could not be archived');
        }
        this.persistedTransientSessionIds.add(sessionId);
      });
      this.transientSessionPersistenceOperations.set(sessionId, persistence);
    }

    try {
      await persistence;
    } finally {
      this.transientSessionPersistenceOperations.delete(sessionId);
    }
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingSessionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const code = 'code' in error ? error.code : undefined;
  return (
    code === 'P2025' ||
    /already deleted|record to delete does not exist|session not found/i.test(toErrorMessage(error))
  );
}
