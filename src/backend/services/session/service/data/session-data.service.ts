import { ApplicationError } from '@/backend/lib/application-error';
import { codexAccountService } from '@/backend/services/codex-accounts';
import { agentSessionLaunchOriginAccessor } from '@/backend/services/session/resources/agent-session-launch-origin.accessor';
import {
  agentSessionAccessor,
  type AgentSessionRecord as PersistenceAgentSessionRecord,
  type AgentSessionRecordWithWorkspace as PersistenceAgentSessionRecordWithWorkspace,
  type AgentSessionSummaryRecord as PersistenceAgentSessionSummaryRecord,
} from '@/backend/services/session/resources/agent-session.accessor';
import {
  type ClosedSessionRecord,
  type ClosedSessionWithWorkspace,
  closedSessionAccessor,
} from '@/backend/services/session/resources/closed-session.accessor';
import { prDedicatedSessionAccessor } from '@/backend/services/session/resources/pr-dedicated-session.accessor';
import {
  readClosedSessionProviderIdentity,
  readClosedSessionTranscript,
} from '@/backend/services/session/service/archive/closed-session-reader';
import { createSessionLaunchMetadata } from '@/backend/services/session/service/data/session-launch-settings';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type {
  AcquirePRDedicatedSessionInput,
  PRDedicatedSessionAcquisition,
  AgentSessionRecord,
  AgentSessionRecordWithWorkspace,
  AgentSessionSummaryRecord,
} from '@/backend/services/session/types';
import type { SessionStatus } from '@/shared/core';
import { eventSessionCreationSchema, type EventSessionCreation } from '@/shared/event-agent-launch';
import type { PRTarget } from '@/shared/pr-monitoring';
import type { Prisma, SessionProvider } from '@prisma-gen/client';
import {
  sessionProviderResolverService,
  type SessionProviderResolverService,
} from './session-provider-resolver.service';

function toAgentSessionSummaryRecord(
  session: PersistenceAgentSessionSummaryRecord
): AgentSessionSummaryRecord {
  return {
    id: session.id,
    workspaceId: session.workspaceId,
    name: session.name,
    workflow: session.workflow,
    workspacePrId: session.workspacePrId,
    model: session.model,
    status: session.status,
    provider: session.provider,
    codexAccountId: session.codexAccountId,
    providerSessionId: session.providerSessionId,
    providerProjectPath: session.providerProjectPath,
    providerProcessPid: session.providerProcessPid,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

function toAgentSessionRecord(session: PersistenceAgentSessionRecord): AgentSessionRecord {
  return { ...toAgentSessionSummaryRecord(session), providerMetadata: session.providerMetadata };
}

function toAgentSessionRecordWithWorkspace(
  session: PersistenceAgentSessionRecordWithWorkspace
): AgentSessionRecordWithWorkspace {
  return {
    ...toAgentSessionRecord(session),
    workspace: {
      status: session.workspace.status,
      worktreePath: session.workspace.worktreePath,
      initErrorMessage: session.workspace.initErrorMessage,
      archiveIncomplete: session.workspace.archiveIncomplete,
    },
  };
}

export interface SessionDataDependencies {
  providerResolver: Pick<SessionProviderResolverService, 'resolveSessionDefaults'>;
  accounts?: Pick<typeof codexAccountService, 'withAccountReservation'>;
  eventAccounts?: Pick<typeof codexAccountService, 'getRuntimeContext' | 'getEnabledAccountIds'>;
}

class SessionDataImplementation {
  constructor(private readonly dependencies: SessionDataDependencies) {}

  // Agent sessions

  findWorkspaceMetadataContext(id: string) {
    return agentSessionAccessor.findWorkspaceMetadataContext(id);
  }

  findWorkspaceIdForSession(id: string, tx?: Prisma.TransactionClient) {
    return agentSessionAccessor.findWorkspaceIdForSession(id, tx);
  }

  findDispatchWorkspace(id: string) {
    return agentSessionAccessor.findDispatchWorkspace(id);
  }

  findAgentSessionModelAndWorkflow(id: string) {
    return agentSessionAccessor.findModelAndWorkflow(id);
  }

  async findAgentSessionById(id: string): Promise<AgentSessionRecordWithWorkspace | null> {
    const session = await agentSessionAccessor.findById(id);
    return session ? toAgentSessionRecordWithWorkspace(session) : null;
  }

  async findAgentSessionsByIds(ids: string[]): Promise<AgentSessionRecord[]> {
    return (await agentSessionAccessor.findByIds(ids)).map(toAgentSessionRecord);
  }

  /** The workspace's sessions without `providerMetadata`; `findAgentSessionById` reads it. */
  async findAgentSessionsByWorkspaceId(
    workspaceId: string,
    filters?: { status?: SessionStatus; provider?: SessionProvider; limit?: number }
  ): Promise<AgentSessionSummaryRecord[]> {
    return (await agentSessionAccessor.findByWorkspaceId(workspaceId, filters)).map(
      toAgentSessionSummaryRecord
    );
  }

  /** Caller has frozen the account under its reservation; never allocate or re-enter it here. */
  async createEventSessionOnce(input: EventSessionCreation): Promise<AgentSessionRecord> {
    const data = eventSessionCreationSchema.parse(input);
    if (data.execution.provider === 'CODEX') {
      const accounts = this.dependencies.eventAccounts ?? codexAccountService;
      try {
        if (!(await accounts.getEnabledAccountIds()).includes(data.execution.codexAccountId)) {
          throw new Error('Account unavailable');
        }
        await accounts.getRuntimeContext(data.execution.codexAccountId);
      } catch {
        // Provider/authentication errors can contain credentials; expose only this stable contract.
        throw new ApplicationError('PRECONDITION_FAILED', 'Frozen Codex account is unavailable');
      }
    }
    const metadata = createSessionLaunchMetadata(data.execution);
    return toAgentSessionRecord(await agentSessionAccessor.createEventOnce(data, metadata ?? {}));
  }

  findEventSessionOrigin(sessionId: string) {
    return agentSessionLaunchOriginAccessor.findBySessionId(sessionId);
  }

  findEventSessionOriginIdentity(sessionId: string, tx?: Prisma.TransactionClient) {
    return agentSessionLaunchOriginAccessor.findIdentityBySessionId(sessionId, tx);
  }

  async createAgentSession(data: {
    workspaceId: string;
    name?: string;
    workspacePrId?: string;
    workflow: string;
    model?: string;
    accessMode?: string;
    reasoningEffort?: string | null;
    planModeEnabled?: boolean;
    provider?: SessionProvider;
    codexAccountId?: string;
    providerProjectPath?: string | null;
  }): Promise<AgentSessionRecord> {
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspaceId: data.workspaceId,
      explicitProvider: data.provider,
      explicitModel: data.model,
    });
    const launchMetadata = createSessionLaunchMetadata(data);
    return this.withAccountBinding(defaults, data, async (codexAccountId) =>
      toAgentSessionRecord(
        await agentSessionAccessor.create({
          ...data,
          ...defaults,
          codexAccountId,
          ...(launchMetadata ? { providerMetadata: launchMetadata } : {}),
        })
      )
    );
  }

  async createAgentSessionWithinWorkspaceLimit(data: {
    workspaceId: string;
    name?: string;
    workspacePrId?: string;
    workflow: string;
    model?: string;
    accessMode?: string;
    reasoningEffort?: string | null;
    planModeEnabled?: boolean;
    provider?: SessionProvider;
    codexAccountId?: string;
    providerProjectPath?: string | null;
    maxSessions: number;
  }) {
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspaceId: data.workspaceId,
      explicitProvider: data.provider,
      explicitModel: data.model,
    });
    const launchMetadata = createSessionLaunchMetadata(data);
    const result = await this.withAccountBinding(defaults, data, (codexAccountId) =>
      agentSessionAccessor.createWithinWorkspaceLimit({
        ...data,
        ...defaults,
        codexAccountId,
        ...(launchMetadata ? { providerMetadata: launchMetadata } : {}),
      })
    );
    return result.outcome === 'created'
      ? { ...result, session: toAgentSessionRecord(result.session) }
      : result;
  }

  async acquirePRDedicatedSession(
    input: AcquirePRDedicatedSessionInput
  ): Promise<PRDedicatedSessionAcquisition> {
    if (input.isCurrent?.() === false) {
      return { outcome: 'unavailable' as const };
    }
    const workspace = await prDedicatedSessionAccessor.findWorkspace(input);
    if (!workspace || input.isCurrent?.() === false) {
      return { outcome: 'unavailable' as const };
    }
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspace,
      workspaceId: input.workspaceId,
      explicitProvider: input.provider,
      explicitModel: input.model,
    });
    if (input.isCurrent?.() === false) {
      return { outcome: 'unavailable' as const };
    }
    // Reuse is decided under the same acquisition lock/transaction as creation.
    // A deleted binding must fall through to a newly validated reservation.
    const reused = await prDedicatedSessionAccessor.acquire({
      ...input,
      ...defaults,
      reuseOnly: true,
    });
    if (reused.outcome !== 'missing') {
      return 'session' in reused
        ? { ...reused, session: toAgentSessionRecord(reused.session) }
        : reused;
    }
    const result = await this.withAccountBinding(defaults, input, (codexAccountId) =>
      prDedicatedSessionAccessor.acquire({ ...input, ...defaults, codexAccountId })
    );
    if (result.outcome === 'missing') {
      throw new Error('Dedicated session acquisition unexpectedly skipped creation');
    }
    return 'session' in result
      ? { ...result, session: toAgentSessionRecord(result.session) }
      : result;
  }
  private withAccountBinding<T>(
    defaults: { provider: SessionProvider; model: string },
    selection: { codexAccountId?: string; reasoningEffort?: string | null },
    create: (accountId: string | null) => Promise<T>
  ): Promise<T> {
    return defaults.provider === 'CODEX'
      ? (this.dependencies.accounts ?? codexAccountService).withAccountReservation(
          {
            accountId: selection.codexAccountId,
            model: defaults.model,
            ...(selection.reasoningEffort !== undefined
              ? { reasoningEffort: selection.reasoningEffort }
              : {}),
          },
          create
        )
      : selection.codexAccountId
        ? Promise.reject(new Error('A Codex account can only be selected for a Codex conversation'))
        : create(null);
  }

  async findPRDedicatedSession(target: PRTarget): Promise<AgentSessionRecord | null> {
    const session = await prDedicatedSessionAccessor.find(target);
    return session ? toAgentSessionRecord(session) : null;
  }
  findExistingBackupSessionIds(tx: Prisma.TransactionClient, ids: readonly string[]) {
    return agentSessionAccessor.findExistingBackupSessionIds(tx, ids);
  }
  restorePRDedicatedSession(
    tx: Prisma.TransactionClient,
    input: PRTarget & { sessionId: string | null }
  ) {
    return prDedicatedSessionAccessor.restore(tx, input);
  }

  updateAgentSession(
    id: string,
    data: {
      name?: string;
      workflow?: string;
      model?: string;
      status?: SessionStatus;
      provider?: SessionProvider;
      providerMetadata?: Prisma.InputJsonValue | null;
      providerSessionId?: string | null;
      providerProjectPath?: string | null;
      providerProcessPid?: number | null;
    }
  ): Promise<AgentSessionRecord> {
    return agentSessionAccessor.update(id, data).then(toAgentSessionRecord);
  }

  deleteAgentSession(id: string): Promise<AgentSessionRecord> {
    return agentSessionAccessor.delete(id).then((session) => {
      sessionDomainService.forgetProviderHistoryIdentity(id);
      return toAgentSessionRecord(session);
    });
  }

  findAgentSessionsWithPid(): Promise<AgentSessionRecord[]> {
    return agentSessionAccessor
      .findWithPid()
      .then((sessions) => sessions.map(toAgentSessionRecord));
  }

  /** The most sessions any one unarchived workspace has against its session limit. */
  findHighestWorkspaceSessionSlotCount(): Promise<number> {
    return agentSessionAccessor.findHighestWorkspaceSlotCount();
  }

  // Closed sessions

  findClosedSessionsByWorkspaceId(
    workspaceId: string,
    limit: number
  ): Promise<ClosedSessionRecord[]> {
    return closedSessionAccessor.findByWorkspaceId(workspaceId, limit);
  }

  findClosedSessionByIdWithWorkspace(id: string): Promise<ClosedSessionWithWorkspace | null> {
    return closedSessionAccessor.findByIdWithWorkspace(id);
  }

  readClosedSessionTranscript(id: string) {
    return readClosedSessionTranscript(id);
  }

  readClosedSessionProviderIdentity(id: string) {
    return readClosedSessionProviderIdentity(id);
  }

  deleteClosedSession(id: string): Promise<ClosedSessionRecord> {
    return closedSessionAccessor.delete(id);
  }
}

export type SessionDataService = Pick<SessionDataImplementation, keyof SessionDataImplementation>;

export function createSessionDataService(
  dependencies: SessionDataDependencies
): SessionDataService {
  return new SessionDataImplementation(dependencies);
}

export const sessionDataService = createSessionDataService({
  providerResolver: sessionProviderResolverService,
});
