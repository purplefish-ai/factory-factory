import type { IdleSuspendChecks } from './session-termination.coordinator';

export type { IdleSuspendChecks };
import type { AcpProcessHandle, AcpRuntimeManager } from '@/backend/services/session/service/acp';
import type {
  SessionArchiveTranscriptBridge,
  SessionLifecycleMessageQueueBridge,
  SessionLifecycleWorkspaceBridge,
} from '@/backend/services/session/service/bridges';
import { getAcpWorkState } from '@/backend/services/session/service/events/session-work-state';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { AgentSessionRecord } from '@/backend/services/session/types';
import type { WorkspaceStatus } from '@/shared/core';
import {
  createInitialSessionRuntimeState,
  type SessionRuntimeState,
} from '@/shared/session-runtime';
import type { SessionContextService } from './session-context.service';
import type { SessionLifecycleGate } from './session-lifecycle-gate';
import { isStaleLoadingRuntime } from './session-runtime-state.helpers';
import type {
  GetOrCreateSessionClientOptions,
  StartSessionOptions,
} from './session-startup.coordinator';
import type { SessionStopReason, StopSessionOptions } from './session-termination.coordinator';
import type { SessionTitleSynchronizer } from './session-title-synchronizer';

export type {
  GetOrCreateSessionClientOptions,
  StartSessionOptions,
} from './session-startup.coordinator';
export type { SessionStopReason, StopSessionOptions } from './session-termination.coordinator';

export type LifecycleBridges = {
  workspace: SessionLifecycleWorkspaceBridge;
  messageQueue?: SessionLifecycleMessageQueueBridge;
  archiveTranscript?: SessionArchiveTranscriptBridge;
};

export type SessionLifecycleServiceDependencies = {
  startupCoordinator: Pick<
    import('./session-startup.coordinator').SessionStartupCoordinator,
    | 'configure'
    | 'startSession'
    | 'restartSession'
    | 'getOrCreateSessionClient'
    | 'ensureSubagentBrowseSession'
  >;
  terminationCoordinator: Pick<
    import('./session-termination.coordinator').SessionTerminationCoordinator,
    'configure' | 'stopSession' | 'stopWorkspaceSessions' | 'stopAllClients' | 'suspendIdleSession'
  >;
  workflowFinalizer: Pick<
    import('./session-workflow-finalizer').SessionWorkflowFinalizer,
    'configure' | 'persistClosedSession' | 'recoverStaleRunningSessions'
  >;
  contextService: Pick<SessionContextService, 'getOptions'>;
  titleSynchronizer: Pick<SessionTitleSynchronizer, 'synchronize'>;
  runtimeManager: Pick<AcpRuntimeManager, 'getClient' | 'isSessionWorking' | 'isStopInProgress'>;
  sessionDomainService: Pick<SessionDomainService, 'getRuntimeSnapshot'>;
  lifecycleGate: Pick<
    SessionLifecycleGate,
    'isSessionStopping' | 'getGeneration' | 'isGenerationCurrent'
  >;
};

export class SessionLifecycleService {
  private configured = false;

  constructor(private readonly dependencies: SessionLifecycleServiceDependencies) {}

  configure(bridges: LifecycleBridges): void {
    this.configured = false;
    this.dependencies.workflowFinalizer.configure({
      workspace: bridges.workspace,
      archiveTranscript: bridges.archiveTranscript,
    });
    this.dependencies.terminationCoordinator.configure({ workspace: bridges.workspace });
    this.dependencies.startupCoordinator.configure({ messageQueue: bridges.messageQueue });
    this.configured = true;
  }

  synchronizeTitle(session: AgentSessionRecord) {
    this.assertConfigured();
    return this.dependencies.titleSynchronizer.synchronize(session);
  }

  async startSession(sessionId: string, options?: StartSessionOptions): Promise<void> {
    this.assertConfigured();
    await this.dependencies.startupCoordinator.startSession(sessionId, options);
  }

  async restartSession(sessionId: string, options?: StartSessionOptions): Promise<void> {
    this.assertConfigured();
    await this.dependencies.startupCoordinator.restartSession(sessionId, options);
  }

  async stopSession(sessionId: string, options?: StopSessionOptions): Promise<void> {
    this.assertConfigured();
    await this.dependencies.terminationCoordinator.stopSession(sessionId, options);
  }

  async stopWorkspaceSessions(
    workspaceId: string,
    options?: { reason?: SessionStopReason }
  ): Promise<void> {
    this.assertConfigured();
    await this.dependencies.terminationCoordinator.stopWorkspaceSessions(workspaceId, options);
  }

  async getOrCreateSessionClient(
    sessionId: string,
    options?: GetOrCreateSessionClientOptions
  ): Promise<AcpProcessHandle> {
    this.assertConfigured();
    return await this.dependencies.startupCoordinator.getOrCreateSessionClient(sessionId, options);
  }

  async ensureSubagentBrowseSession(sessionId: string): Promise<boolean> {
    this.assertConfigured();
    return await this.dependencies.startupCoordinator.ensureSubagentBrowseSession(sessionId);
  }

  getSessionClient(sessionId: string): AcpProcessHandle | undefined {
    return this.dependencies.runtimeManager.getClient(sessionId);
  }

  getRuntimeSnapshot(sessionId: string): SessionRuntimeState {
    const fallback = createInitialSessionRuntimeState();
    const persisted = this.dependencies.sessionDomainService.getRuntimeSnapshot(sessionId);
    const base = persisted ?? fallback;

    const acpClient = this.dependencies.runtimeManager.getClient(sessionId);
    if (acpClient) {
      // A live process can outlast a failed prompt. The next prompt explicitly
      // clears this error; background activity alone cannot turn it into success.
      if (base.phase === 'error') {
        return {
          ...base,
          processState: 'alive',
          activity: 'IDLE',
          work: getAcpWorkState(acpClient).work,
        };
      }
      const isWorking = this.dependencies.runtimeManager.isSessionWorking(sessionId);
      return {
        // Installing a live handle precedes startup configuration and persistence.
        // No prompt in flight during that window does not mean startup is finished.
        phase: isWorking ? 'running' : base.phase === 'starting' ? 'starting' : 'idle',
        processState: 'alive',
        activity: isWorking ? 'WORKING' : 'IDLE',
        ...getAcpWorkState(acpClient),
        updatedAt: base.updatedAt,
      };
    }

    if (this.dependencies.runtimeManager.isStopInProgress(sessionId)) {
      return {
        ...base,
        phase: 'stopping',
        updatedAt: base.updatedAt,
      };
    }

    if (isStaleLoadingRuntime(base)) {
      return {
        ...base,
        phase: 'idle',
        processState: 'stopped',
        activity: 'IDLE',
        updatedAt: base.updatedAt,
      };
    }

    return base;
  }

  isSessionStopping(sessionId: string): boolean {
    return this.dependencies.lifecycleGate.isSessionStopping(sessionId);
  }

  getStopGeneration(sessionId: string): number {
    return this.dependencies.lifecycleGate.getGeneration(sessionId);
  }

  isStopGenerationCurrent(sessionId: string, stopGeneration: number): boolean {
    return this.dependencies.lifecycleGate.isGenerationCurrent(sessionId, stopGeneration);
  }

  getSessionOptions(sessionId: string): Promise<{
    workingDir: string;
    resumeProviderSessionId: string | undefined;
    model: string;
    workspaceStatus: WorkspaceStatus;
  } | null> {
    return this.dependencies.contextService.getOptions(sessionId);
  }

  /** See `SessionTerminationCoordinator.suspendIdleSession`. */
  async suspendIdleSession(sessionId: string, checks: IdleSuspendChecks): Promise<boolean> {
    this.assertConfigured();
    return await this.dependencies.terminationCoordinator.suspendIdleSession(sessionId, checks);
  }

  async stopAllClients(timeoutMs = 5000): Promise<void> {
    this.assertConfigured();
    await this.dependencies.terminationCoordinator.stopAllClients(timeoutMs);
  }

  persistClosedSession(sessionId: string): Promise<void> {
    this.assertConfigured();
    return this.dependencies.workflowFinalizer.persistClosedSession(sessionId);
  }
  recoverStaleRunningSessions(): Promise<number> {
    this.assertConfigured();
    return this.dependencies.workflowFinalizer.recoverStaleRunningSessions();
  }

  private assertConfigured(): void {
    if (!this.configured) {
      throw new Error('SessionLifecycleService not configured: lifecycle bridges missing');
    }
  }
}
