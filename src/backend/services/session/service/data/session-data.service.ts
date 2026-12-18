import { randomUUID } from 'node:crypto';
import { ApplicationError } from '@/backend/lib/application-error';
import {
  codexAccountService,
  NATIVE_DEFAULT_CODEX_ACCOUNT_ID,
} from '@/backend/services/codex-accounts';
import { agentSessionLaunchOriginAccessor } from '@/backend/services/session/resources/agent-session-launch-origin.accessor';
import {
  agentSessionAccessor,
  type AgentSessionRecord as PersistenceAgentSessionRecord,
  type AgentSessionRecordWithWorkspace as PersistenceAgentSessionRecordWithWorkspace,
  type AgentSessionSummaryRecord as PersistenceAgentSessionSummaryRecord,
  type BusiestWorkspaceSlots,
} from '@/backend/services/session/resources/agent-session.accessor';
import {
  type ClosedSessionRecord,
  type ClosedSessionWithWorkspace,
  closedSessionAccessor,
} from '@/backend/services/session/resources/closed-session.accessor';
import {
  findInitialSession,
  type InitialRequest,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { prDedicatedSessionAccessor } from '@/backend/services/session/resources/pr-dedicated-session.accessor';
import { claudeAccountService } from '@/backend/services/session/service/accounts/claude-account-composition';
import {
  listAcpProviderHistory,
  readAcpProviderHistoryPreview,
} from '@/backend/services/session/service/acp/acp-provider-history';
import {
  readClosedSessionProviderIdentity,
  readClosedSessionTranscript,
} from '@/backend/services/session/service/archive/closed-session-reader';
import {
  loadSessionHistoryMessages,
  type SessionHistoryIdentity,
} from '@/backend/services/session/service/data/session-history-messages';
import { createSessionLaunchMetadata } from '@/backend/services/session/service/data/session-launch-settings';
import { resolveSessionProviderAccount } from '@/backend/services/session/service/providers/session-provider-account';
import { sessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import {
  PENDING_PROVIDER_HISTORY_WORKFLOW,
  type AcquirePRDedicatedSessionInput,
  type PRDedicatedSessionAcquisition,
  type AgentSessionRecord,
  type AgentSessionRecordWithWorkspace,
  type AgentSessionSummaryRecord,
  type SessionActionSource,
  type SessionActionTarget,
} from '@/backend/services/session/types';
import type { HistoryMessage } from '@/shared/acp-protocol';
import type { SessionStatus } from '@/shared/core';
import { eventSessionCreationSchema, type EventSessionCreation } from '@/shared/event-agent-launch';
import { prEventDeliveryId, type PRTarget } from '@/shared/pr-monitoring';
import type { SessionSummary } from '@/shared/session-runtime';
import type { Prisma, SessionProvider } from '@prisma-gen/client';
import { claudeSessionHistoryLoaderService } from './session-history-loader.service';
import {
  sessionProviderResolverService,
  type SessionProviderResolverService,
} from './session-provider-resolver.service';

function assertOrdinaryWorkflow(workflow: string | undefined): void {
  if (workflow === PENDING_PROVIDER_HISTORY_WORKFLOW) {
    throw new ApplicationError('INVALID_INPUT', 'The history attachment workflow is reserved');
  }
}

function toAgentSessionSummaryRecord(
  session: PersistenceAgentSessionSummaryRecord
): AgentSessionSummaryRecord {
  return {
    id: session.id,
    workspaceId: session.workspaceId,
    name: session.name,
    workflow: session.workflow,
    actionTurnId: session.actionTurnId,
    inferredAction: session.inferredAction,
    attentionDismissal: session.attentionDismissal,
    workspacePrId: session.workspacePrId,
    model: session.model,
    status: session.status,
    provider: session.provider,
    codexAccountId: session.codexAccountId,
    claudeAccountId: session.claudeAccountId,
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
  claudeAccounts?: Pick<typeof claudeAccountService, 'withAccountReservation'>;
  eventAccounts?: Pick<typeof codexAccountService, 'getRuntimeContext' | 'getEnabledAccountIds'>;
}

type ProviderHistoryScope = {
  provider: SessionProvider;
  accountId?: string;
  cwd: string;
  cursor?: string;
};

function resolveProviderHistoryAccount({ provider, accountId, cwd }: ProviderHistoryScope) {
  return resolveSessionProviderAccount(
    {
      provider,
      codexAccountId: provider === 'CODEX' ? (accountId ?? NATIVE_DEFAULT_CODEX_ACCOUNT_ID) : null,
      claudeAccountId: provider === 'CLAUDE' ? (accountId ?? null) : null,
    },
    cwd
  );
}

class SessionDataImplementation {
  constructor(private readonly dependencies: SessionDataDependencies) {}

  async listProviderHistory(input: ProviderHistoryScope) {
    return listAcpProviderHistory({ ...input, ...(await resolveProviderHistoryAccount(input)) });
  }

  async readProviderHistoryPreview(input: ProviderHistoryScope & { providerSessionId: string }) {
    return readAcpProviderHistoryPreview({
      ...input,
      ...(await resolveProviderHistoryAccount(input)),
    });
  }

  async acquireProviderHistorySession(input: {
    workspaceId: string;
    provider: SessionProvider;
    accountId?: string;
    providerSessionId: string;
    cwd: string;
    title: string | null;
    maxSessions: number;
  }) {
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspaceId: input.workspaceId,
      explicitProvider: input.provider,
    });
    const result = await this.withAccountBinding(
      { provider: defaults.provider },
      input.provider === 'CODEX'
        ? { codexAccountId: input.accountId ?? NATIVE_DEFAULT_CODEX_ACCOUNT_ID }
        : { claudeAccountId: input.accountId, selectClaudeAccount: false },
      (accounts) =>
        agentSessionAccessor.acquireProviderHistorySession({
          ...defaults,
          ...accounts,
          workspaceId: input.workspaceId,
          providerSessionId: input.providerSessionId,
          alternateProviderSessionIds:
            input.provider === 'CODEX' ? [`sess_${input.providerSessionId}`] : undefined,
          providerProjectPath: input.cwd,
          name: input.title ?? undefined,
          workflow: 'followup',
          maxSessions: input.maxSessions,
        })
    );
    if (result.outcome === 'created' && result.retiredSessionId) {
      sessionDomainService.clearSession(result.retiredSessionId, { permanentlyDeleted: true });
    }
    return 'session' in result
      ? { outcome: result.outcome, session: toAgentSessionRecord(result.session) }
      : result;
  }

  completeProviderHistorySession(
    session: AgentSessionRecord,
    assertCurrent: () => void
  ): Promise<void> {
    return agentSessionAccessor.completeProviderHistorySession(
      {
        ...session,
        codexAccountId: session.codexAccountId ?? null,
        claudeAccountId: session.claudeAccountId ?? null,
      },
      assertCurrent
    );
  }

  async rollbackProviderHistorySession(id: string): Promise<void> {
    if (await agentSessionAccessor.rollbackProviderHistorySession(id)) {
      sessionDomainService.forgetProviderHistoryIdentity(id);
    }
  }

  // Agent sessions

  async reserveAction(id: string, source: SessionActionSource) {
    // A MAIN chat can receive a batch for several PRs. Resolve only the last
    // delivery card, and verify its session and membership in the database.
    const input = source.replyAt
      ? undefined
      : sessionDomainService
          .getTranscriptSnapshot(id)
          .findLast((row) => row.source === 'user' || row.message?.type === 'pr_update');
    const deliveryId =
      input?.message?.type === 'pr_update' ? prEventDeliveryId(input.message.text) : undefined;
    const changed = await agentSessionAccessor.reserveAction(id, { ...source, deliveryId });
    if (changed) {
      sessionDomainService.emit('inferred_action_changed', { sessionId: id });
    }
    return changed;
  }

  releaseAction(id: string, turnId?: string) {
    return agentSessionAccessor.releaseAction(id, turnId);
  }

  async dismissInferredAction(sessionId: string, turnId: string) {
    const dismissed = await agentSessionAccessor.dismissInferredAction(sessionId, turnId);
    if (dismissed) {
      sessionDomainService.emit('inferred_action_changed', { sessionId });
    }
    return dismissed;
  }

  async markAttentionDone(sessionId: string, turnId: string | null, key: string | null) {
    const token = randomUUID();
    if (!(await agentSessionAccessor.markAttentionDone(sessionId, turnId, key, token))) {
      return null;
    }
    sessionDomainService.emit('inferred_action_changed', { sessionId });
    return token;
  }

  async undoAttentionDone(sessionId: string, token: string) {
    const restored = await agentSessionAccessor.undoAttentionDone(sessionId, token);
    if (restored) {
      sessionDomainService.emit('inferred_action_changed', { sessionId });
    }
    return restored;
  }

  async reconcileAction(id: string, target?: SessionActionTarget) {
    if (await agentSessionAccessor.reconcileAction(id, target)) {
      sessionDomainService.emit('inferred_action_changed', { sessionId: id });
    }
  }

  async acceptAction(
    id: string,
    source: SessionActionSource,
    action: NonNullable<SessionSummary['inferredAction']>
  ) {
    const accepted = await agentSessionAccessor.acceptAction(id, source, action);
    if (accepted) {
      sessionDomainService.emit('inferred_action_changed', { sessionId: id });
    }
    return accepted;
  }

  findWorkspaceMetadataContext(id: string) {
    return agentSessionAccessor.findWorkspaceMetadataContext(id);
  }

  findWorkspaceIdForSession(id: string, tx?: Prisma.TransactionClient) {
    return agentSessionAccessor.findWorkspaceIdForSession(id, tx);
  }

  findDispatchWorkspace(id: string) {
    return agentSessionAccessor.findDispatchWorkspace(id);
  }

  async findAgentSessionById(id: string): Promise<AgentSessionRecordWithWorkspace | null> {
    const session = await agentSessionAccessor.findById(id);
    return session ? toAgentSessionRecordWithWorkspace(session) : null;
  }

  async findAgentSessionsByIds(ids: string[]): Promise<AgentSessionRecord[]> {
    return (await agentSessionAccessor.findByIds(ids)).map(toAgentSessionRecord);
  }

  /** The workspace's sessions without `providerMetadata`; `findAgentSessionById` reads it. */
  /** A session's provider history for read-only analysis; null when unavailable. */
  loadHistoryMessages(
    session: SessionHistoryIdentity,
    worktreePath: string | null
  ): Promise<HistoryMessage[] | null> {
    return loadSessionHistoryMessages(session, worktreePath);
  }

  async findAgentSessionsByWorkspaceId(
    workspaceId: string,
    filters?: {
      status?: SessionStatus;
      provider?: SessionProvider;
      limit?: number;
      hidePendingProviderHistory?: boolean;
    }
  ): Promise<AgentSessionSummaryRecord[]> {
    return (await agentSessionAccessor.findByWorkspaceId(workspaceId, filters)).map(
      toAgentSessionSummaryRecord
    );
  }

  readClaudeToolHistory(
    input: Parameters<typeof claudeSessionHistoryLoaderService.readToolHistory>[0]
  ) {
    return claudeSessionHistoryLoaderService.readToolHistory(input);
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
    claudeAccountId?: string;
    selectClaudeAccount?: boolean;
    providerProjectPath?: string | null;
  }): Promise<AgentSessionRecord> {
    assertOrdinaryWorkflow(data.workflow);
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspaceId: data.workspaceId,
      explicitProvider: data.provider,
      explicitModel: data.model,
    });
    const launchMetadata = createSessionLaunchMetadata(data);
    return this.withAccountBinding(defaults, data, async (accounts) =>
      toAgentSessionRecord(
        await agentSessionAccessor.create({
          ...data,
          ...defaults,
          ...accounts,
          ...(launchMetadata ? { providerMetadata: launchMetadata } : {}),
        })
      )
    );
  }

  async findInitialSession(workspaceId: string, request: InitialRequest) {
    const session = await findInitialSession(workspaceId, request);
    return session ? toAgentSessionRecord(session) : null;
  }

  async createAgentSessionWithinWorkspaceLimit(data: {
    initialMessage?: string;
    initialRequest?: InitialRequest;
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
    claudeAccountId?: string;
    selectClaudeAccount?: boolean;
    providerProjectPath?: string | null;
    maxSessions: number;
  }) {
    assertOrdinaryWorkflow(data.workflow);
    const defaults = await this.dependencies.providerResolver.resolveSessionDefaults({
      workspaceId: data.workspaceId,
      explicitProvider: data.provider,
      explicitModel: data.model,
    });
    const launchMetadata = createSessionLaunchMetadata(data);
    const result = await this.withAccountBinding(defaults, data, (accounts) =>
      agentSessionAccessor.createWithinWorkspaceLimit({
        ...data,
        ...defaults,
        ...accounts,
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
    const result = await this.withAccountBinding(
      defaults,
      { ...input, selectClaudeAccount: false },
      (accounts) => prDedicatedSessionAccessor.acquire({ ...input, ...defaults, ...accounts })
    );
    if (result.outcome === 'missing') {
      throw new Error('Dedicated session acquisition unexpectedly skipped creation');
    }
    return 'session' in result
      ? { ...result, session: toAgentSessionRecord(result.session) }
      : result;
  }
  private withAccountBinding<T>(
    defaults: { provider: SessionProvider; model?: string },
    selection: {
      codexAccountId?: string;
      claudeAccountId?: string;
      selectClaudeAccount?: boolean;
      reasoningEffort?: string | null;
    },
    create: (accounts: {
      codexAccountId: string | null;
      claudeAccountId?: string | null;
    }) => Promise<T>
  ): Promise<T> {
    const settings = {
      model: defaults.model,
      ...(selection.reasoningEffort !== undefined
        ? { reasoningEffort: selection.reasoningEffort }
        : {}),
    };
    if (defaults.provider === 'CODEX') {
      if (selection.claudeAccountId !== undefined) {
        return Promise.reject(
          new Error('A Claude account can only be selected for a Claude conversation')
        );
      }
      return (this.dependencies.accounts ?? codexAccountService).withAccountReservation(
        { ...settings, accountId: selection.codexAccountId },
        (codexAccountId) => create({ codexAccountId })
      );
    }
    if (selection.codexAccountId !== undefined) {
      return Promise.reject(
        new Error('A Codex account can only be selected for a Codex conversation')
      );
    }
    if (selection.selectClaudeAccount === false && selection.claudeAccountId === undefined) {
      return create({ codexAccountId: null });
    }
    return (this.dependencies.claudeAccounts ?? claudeAccountService).withAccountReservation(
      { ...settings, accountId: selection.claudeAccountId },
      (claudeAccountId) => create({ codexAccountId: null, claudeAccountId })
    );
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
    assertOrdinaryWorkflow(data.workflow);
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

  /** The unarchived workspace with the most sessions against its session limit, if any. */
  findBusiestWorkspaceSessionSlots(): Promise<BusiestWorkspaceSlots | null> {
    return agentSessionAccessor.findBusiestWorkspaceSlots();
  }

  // Closed sessions

  findClosedSessionsByWorkspaceId(
    workspaceId: string,
    limit: number,
    history?: Parameters<typeof closedSessionAccessor.findByWorkspaceId>[2]
  ): Promise<ClosedSessionRecord[]> {
    return closedSessionAccessor.findByWorkspaceId(workspaceId, limit, history);
  }

  findClosedSessionByIdWithWorkspace(id: string): Promise<ClosedSessionWithWorkspace | null> {
    return closedSessionAccessor.findByIdWithWorkspace(id);
  }

  readClosedSessionTranscript(id: string) {
    return readClosedSessionTranscript(id);
  }

  readClosedSessionProviderIdentity(id: string, options?: { headerOnly?: boolean }) {
    return readClosedSessionProviderIdentity(id, options);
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
