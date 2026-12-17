import { z } from 'zod';
import { prisma } from '@/backend/db';
import { isProcessRunning } from '@/backend/lib/process-liveness';
import {
  PENDING_PROVIDER_HISTORY_WORKFLOW,
  type SessionActionSource,
  type SessionActionTarget,
} from '@/backend/services/session/types';
import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import { NATIVE_DEFAULT_CODEX_ACCOUNT_ID } from '@/shared/codex-accounts';
import { SessionStatus, WorkspaceStatus } from '@/shared/core';
import { eventSessionCreationSchema, type EventSessionCreation } from '@/shared/event-agent-launch';
import type { SessionSummary } from '@/shared/session-runtime';
import { PENDING_REPLY_LABEL } from '@/shared/workspace-conversation-summary';
import { type AgentSession, Prisma, type SessionProvider } from '@prisma-gen/client';
import { agentSessionLaunchOriginAccessor } from './agent-session-launch-origin.accessor';
import { findEventSessionForCreation } from './event-session-creation';
import {
  admitInitial,
  pinFirstConversation,
  reviewPromptBindings,
  promptBinding,
} from './human-prompt.accessor';

export type AgentSessionRecord = AgentSession;

/** Session loads only need workspace init fields. Full rows also carry logs and initial attachments. */
const sessionWorkspaceSelect = {
  status: true,
  worktreePath: true,
  archiveIncomplete: true,
  initErrorMessage: true,
} satisfies Prisma.WorkspaceSelect;

export type AgentSessionRecordWithWorkspace = Prisma.AgentSessionGetPayload<{
  include: { workspace: { select: typeof sessionWorkspaceSelect } };
}>;

/**
 * A session without `providerMetadata` (provider config snapshots), for list
 * reads that never use it. Reads that need it go through `findById`.
 */
export type AgentSessionSummaryRecord = Omit<AgentSession, 'providerMetadata'>;

const ACTIVE_AGENT_SESSION_STATUSES: SessionStatus[] = [SessionStatus.RUNNING, SessionStatus.IDLE];

/**
 * Sessions that use a workspace session slot. Finished adversarial reviews keep
 * their transcript but no slot; this mirrors isFinishedAdversarialReview, where
 * an empty provider session ID means the review never started. The limit is
 * checked only at creation, so resuming a finished review can briefly exceed it.
 */
export function workspaceSessionSlotWhere(workspaceId: string): Prisma.AgentSessionWhereInput {
  return { workspaceId, ...sessionSlotWhere() };
}

function sessionSlotWhere(): Prisma.AgentSessionWhereInput {
  return {
    status: { in: ACTIVE_AGENT_SESSION_STATUSES },
    NOT: {
      AND: [
        { workflow: ADVERSARIAL_REVIEW_WORKFLOW },
        { status: SessionStatus.IDLE },
        { providerSessionId: { not: null } },
        { providerSessionId: { not: '' } },
      ],
    },
  };
}

export interface AgentSessionFilters {
  status?: SessionStatus;
  provider?: SessionProvider;
  limit?: number;
  hidePendingProviderHistory?: boolean;
}

export interface CreateAgentSessionInput {
  workspaceId: string;
  name?: string;
  workflow: string;
  workspacePrId?: string | null;
  model: string;
  provider: SessionProvider;
  codexAccountId?: string | null;
  claudeAccountId?: string | null;
  providerProjectPath?: string | null;
  providerSessionId?: string;
  providerMetadata?: Prisma.InputJsonValue;
}

export interface UpdateAgentSessionInput {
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

const toAgentSessionUpdateData = (
  data: UpdateAgentSessionInput
): Prisma.AgentSessionUpdateManyMutationInput => {
  if ('codexAccountId' in data || 'claudeAccountId' in data) {
    throw new Error('A conversation account binding is immutable');
  }
  return {
    name: data.name,
    workflow: data.workflow,
    model: data.model,
    status: data.status,
    provider: data.provider,
    providerMetadata:
      data.providerMetadata === undefined
        ? undefined
        : data.providerMetadata === null
          ? Prisma.JsonNull
          : data.providerMetadata,
    providerSessionId: data.providerSessionId,
    providerProjectPath: data.providerProjectPath,
    providerProcessPid: data.providerProcessPid,
  };
};

export interface CreateLimitedAgentSessionInput extends CreateAgentSessionInput {
  initialMessage?: string;
  reasoningEffort?: string | null;
  planModeEnabled?: boolean;
  maxSessions: number;
}

/** The unarchived workspace holding the most session slots, and how many it holds. */
export interface BusiestWorkspaceSlots {
  workspaceId: string;
  slotCount: number;
}

export type LimitedAgentSessionCreation =
  | { outcome: 'limit_reached' }
  | { outcome: 'created'; session: AgentSessionRecord };

type ProviderHistorySessionInput = CreateLimitedAgentSessionInput & {
  providerSessionId: string;
  alternateProviderSessionIds?: string[];
  providerProjectPath: string;
};

type ProviderHistorySessionAcquisition =
  | { outcome: 'created'; session: AgentSessionRecord; retiredSessionId?: string }
  | { outcome: 'limit_reached' }
  | { outcome: 'existing'; session: AgentSessionRecord }
  | { outcome: 'workspace_unavailable' }
  | { outcome: 'attachment_busy' };

type PendingProviderHistorySession = Pick<
  AgentSessionRecord,
  | 'id'
  | 'workspaceId'
  | 'provider'
  | 'providerSessionId'
  | 'providerProjectPath'
  | 'codexAccountId'
  | 'claudeAccountId'
>;

const historyAttachMetadata = z.object({
  providerHistoryAttachOwnerPid: z.number().int().positive(),
});

async function hasLiveHistoryAttachOwner(metadata: Prisma.JsonValue): Promise<boolean> {
  const claim = historyAttachMetadata.safeParse(metadata);
  if (!claim.success) {
    return false;
  }
  const pid = claim.data.providerHistoryAttachOwnerPid;
  return pid === process.pid || (await isProcessRunning(pid));
}

function withoutHistoryAttachOwner(metadata: Prisma.JsonValue): Prisma.JsonObject {
  const clean =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { ...metadata } : {};
  delete clean.providerHistoryAttachOwnerPid;
  return clean;
}

export interface ProviderIdentityRolloverInput {
  previousProviderSessionId: string;
  providerSessionId: string;
  expectedUpdatedAt: Date;
  expectedProviderMetadata: AgentSessionRecord['providerMetadata'];
  providerMetadata: Prisma.InputJsonValue;
}

export type ProviderIdentityExpectation = Pick<
  AgentSessionRecord,
  'providerSessionId' | 'providerMetadata' | 'updatedAt'
>;

export interface AgentSessionAccessor {
  runWorkspaceAcquisition<T>(workspaceId: string, operation: () => Promise<T>): Promise<T>;
  updateIfProviderIdentity(
    id: string,
    expected: ProviderIdentityExpectation,
    data: Omit<UpdateAgentSessionInput, 'providerSessionId'>
  ): Promise<number>;
  rolloverProviderIdentity(id: string, input: ProviderIdentityRolloverInput): Promise<number>;
  createEventOnce(
    input: EventSessionCreation,
    providerMetadata: Prisma.InputJsonValue
  ): Promise<AgentSessionRecord>;
  create(data: CreateAgentSessionInput): Promise<AgentSessionRecord>;
  createWithinWorkspaceLimit(
    data: CreateLimitedAgentSessionInput
  ): Promise<LimitedAgentSessionCreation>;
  acquireProviderHistorySession(
    data: ProviderHistorySessionInput
  ): Promise<ProviderHistorySessionAcquisition>;
  completeProviderHistorySession(
    session: PendingProviderHistorySession,
    assertCurrent: () => void
  ): Promise<void>;
  rollbackProviderHistorySession(id: string): Promise<boolean>;
  reserveAction(
    id: string,
    source: SessionActionSource & { deliveryId?: string }
  ): Promise<boolean>;
  releaseAction(id: string, turnId?: string): Promise<void>;
  dismissInferredAction(id: string, turnId: string): Promise<boolean>;
  markAttentionDone(
    id: string,
    turnId: string | null,
    key: string | null,
    token: string
  ): Promise<boolean>;
  undoAttentionDone(id: string, token: string): Promise<boolean>;
  reconcileAction(id: string, target?: SessionActionTarget): Promise<boolean>;
  acceptAction(
    id: string,
    source: SessionActionSource,
    action: NonNullable<SessionSummary['inferredAction']>
  ): Promise<boolean>;
  findWorkspaceMetadataContext(
    id: string
  ): Promise<Pick<
    AgentSession,
    'workspaceId' | 'provider' | 'codexAccountId' | 'claudeAccountId'
  > | null>;
  findConfigSnapshotState(
    id: string
  ): Promise<(ProviderIdentityExpectation & { model: string }) | null>;
  findWorkspaceIdForSession(id: string, tx?: Prisma.TransactionClient): Promise<string | null>;
  findDispatchWorkspace(id: string): Promise<AgentSessionRecordWithWorkspace['workspace'] | null>;
  findById(id: string): Promise<AgentSessionRecordWithWorkspace | null>;
  findByIds(ids: string[]): Promise<AgentSessionRecord[]>;
  findExistingBackupSessionIds(
    tx: Prisma.TransactionClient,
    ids: readonly string[]
  ): Promise<Set<string>>;
  findByWorkspaceId(
    workspaceId: string,
    filters?: AgentSessionFilters
  ): Promise<AgentSessionSummaryRecord[]>;
  update(id: string, data: UpdateAgentSessionInput): Promise<AgentSessionRecord>;
  updateIfStatus(
    id: string,
    data: UpdateAgentSessionInput,
    allowedStatuses: SessionStatus[]
  ): Promise<number>;
  delete(id: string): Promise<AgentSessionRecord>;
  findWithPid(): Promise<AgentSessionRecord[]>;
  findBusiestWorkspaceSlots(): Promise<BusiestWorkspaceSlots | null>;
  recoverStaleRunning(): Promise<number>;
}

const actionEligible = Prisma.sql`
    EXISTS (SELECT 1 FROM "Workspace" WHERE "id" = "AgentSession"."workspaceId"
      AND "status" NOT IN ('ARCHIVING', 'ARCHIVED'))
  `;

class PrismaAgentSessionAccessor implements AgentSessionAccessor {
  /** Serialises per-workspace acquisition to prevent count-then-create races. */
  private readonly workspaceAcquisitionQueue = new Map<string, Promise<unknown>>();

  createEventOnce(input: EventSessionCreation, providerMetadata: Prisma.InputJsonValue) {
    const data = eventSessionCreationSchema.parse(input);
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "AgentSession" SET "id" = "id" WHERE 0`;
      const existing = await findEventSessionForCreation(tx, data);
      if (existing) {
        return existing;
      }
      const session = await tx.agentSession.create({
        data: {
          id: data.id,
          workspaceId: data.workspaceId,
          name: 'Agent',
          workflow: 'event-agent',
          provider: data.execution.provider,
          model: data.execution.model,
          codexAccountId: data.execution.codexAccountId,
          providerMetadata,
        },
      });
      await agentSessionLaunchOriginAccessor.create(tx, data);
      return session;
    });
  }

  async create(
    data: CreateAgentSessionInput,
    db: Prisma.TransactionClient = prisma
  ): Promise<AgentSessionRecord> {
    return await db.agentSession.create({
      data: {
        workspaceId: data.workspaceId,
        name: data.name,
        workflow: data.workflow,
        workspacePrId: data.workspacePrId,
        model: data.model,
        provider: data.provider,
        ...(data.codexAccountId !== undefined ? { codexAccountId: data.codexAccountId } : {}),
        ...(data.claudeAccountId !== undefined ? { claudeAccountId: data.claudeAccountId } : {}),
        providerProjectPath: data.providerProjectPath ?? null,
        providerSessionId: data.providerSessionId,
        ...(data.providerMetadata !== undefined ? { providerMetadata: data.providerMetadata } : {}),
      },
    });
  }

  createWithinWorkspaceLimit(
    data: CreateLimitedAgentSessionInput
  ): Promise<LimitedAgentSessionCreation> {
    return this.runWorkspaceAcquisition(data.workspaceId, () =>
      this.doCreateWithinWorkspaceLimit(data)
    );
  }

  acquireProviderHistorySession(
    data: ProviderHistorySessionInput
  ): Promise<ProviderHistorySessionAcquisition> {
    return this.runWorkspaceAcquisition(data.workspaceId, () =>
      prisma.$transaction(async (tx) => {
        // Take the write lock before checking identity and capacity so another
        // process sharing this database cannot insert between either read and create.
        await tx.$executeRaw`UPDATE "AgentSession" SET "id" = "id" WHERE 0`;
        const workspace = await tx.workspace.findUnique({
          where: { id: data.workspaceId },
          select: { status: true, worktreePath: true },
        });
        if (
          workspace?.status !== WorkspaceStatus.READY ||
          workspace.worktreePath !== data.providerProjectPath
        ) {
          return { outcome: 'workspace_unavailable' };
        }
        const existing = await tx.agentSession.findFirst({
          where: {
            workspaceId: data.workspaceId,
            provider: data.provider,
            providerSessionId: {
              in: [data.providerSessionId, ...(data.alternateProviderSessionIds ?? [])],
            },
            ...(data.codexAccountId === NATIVE_DEFAULT_CODEX_ACCOUNT_ID
              ? { OR: [{ codexAccountId: null }, { codexAccountId: data.codexAccountId }] }
              : { codexAccountId: data.codexAccountId ?? null }),
            claudeAccountId: data.claudeAccountId ?? null,
          },
          orderBy: { createdAt: 'asc' },
        });
        if (existing) {
          if (
            existing.providerProjectPath !== null &&
            existing.providerProjectPath !== data.providerProjectPath
          ) {
            return { outcome: 'workspace_unavailable' };
          }
          if (existing.workflow !== PENDING_PROVIDER_HISTORY_WORKFLOW) {
            return { outcome: 'existing', session: existing };
          }
          if (await hasLiveHistoryAttachOwner(existing.providerMetadata)) {
            return { outcome: 'attachment_busy' };
          }
        }
        if (await this.isWorkspaceAtCapacity(data, tx, existing?.id)) {
          return { outcome: 'limit_reached' };
        }
        if (existing) {
          // Replace abandoned claims with a fresh row ID, fencing callbacks from
          // the previous startup attempt without conflating backend and adapter PIDs.
          await tx.agentSession.delete({ where: { id: existing.id } });
        }
        return {
          outcome: 'created',
          retiredSessionId: existing?.id,
          session: await this.create(
            {
              ...data,
              workflow: PENDING_PROVIDER_HISTORY_WORKFLOW,
              providerMetadata: { providerHistoryAttachOwnerPid: process.pid },
            },
            tx
          ),
        };
      })
    );
  }

  async completeProviderHistorySession(
    session: PendingProviderHistorySession,
    assertCurrent: () => void
  ): Promise<void> {
    await prisma.$transaction(async (tx) => {
      assertCurrent();
      await tx.$executeRaw`UPDATE "AgentSession" SET "id" = "id" WHERE 0`;
      const current = await tx.agentSession.findUnique({
        where: { id: session.id },
        select: { providerMetadata: true },
      });
      assertCurrent();
      const result = await tx.agentSession.updateMany({
        where: {
          id: session.id,
          workspaceId: session.workspaceId,
          provider: session.provider,
          providerSessionId: session.providerSessionId,
          providerProjectPath: session.providerProjectPath,
          codexAccountId: session.codexAccountId,
          claudeAccountId: session.claudeAccountId,
          workflow: PENDING_PROVIDER_HISTORY_WORKFLOW,
          workspace: {
            status: WorkspaceStatus.READY,
            worktreePath: session.providerProjectPath,
          },
        },
        data: {
          workflow: 'followup',
          providerMetadata: withoutHistoryAttachOwner(current?.providerMetadata ?? null),
        },
      });
      assertCurrent();
      if (result.count !== 1) {
        throw new Error('The selected provider conversation or workspace changed during startup');
      }
    });
  }

  async rollbackProviderHistorySession(id: string): Promise<boolean> {
    const where = { id, workflow: PENDING_PROVIDER_HISTORY_WORKFLOW };
    try {
      return (await prisma.agentSession.deleteMany({ where })).count === 1;
    } catch {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "AgentSession" SET "id" = "id" WHERE 0`;
        const reservation = await tx.agentSession.findUnique({
          where,
          select: { providerMetadata: true },
        });
        if (reservation) {
          await tx.agentSession.updateMany({
            where,
            data: {
              status: SessionStatus.FAILED,
              providerProcessPid: null,
              providerMetadata: {
                ...withoutHistoryAttachOwner(reservation.providerMetadata),
                rollbackReason: 'startup_failed_after_create',
              },
            },
          });
        }
      });
      return false;
    }
  }

  // Display metadata must not advance updatedAt: session ordering and provider
  // identity compare-and-swap both depend on that clock.
  async reserveAction(id: string, source: SessionActionSource & { deliveryId?: string }) {
    const reply = source.replyAt
      ? JSON.stringify({
          kind: 'reply',
          text: PENDING_REPLY_LABEL,
          timestamp: source.replyAt,
          sourceMessageId: source.sourceMessageId,
          ...(source.delegatedMerge && { delegatedMerge: true }),
        })
      : null;
    // Freeze the PR membership in the same statement as the turn reservation.
    // Never link a general chat just because a sibling is discussing a PR.
    const written = await prisma.$executeRaw`
      WITH linked AS (
        SELECT pr.id, pr.state, s.workspacePrId,
          pr.number IN (SELECT value FROM json_each(${JSON.stringify(source.prNumbers ?? [])})) AS mentioned,
          EXISTS (SELECT 1 FROM WorkspacePRDelivery d JOIN WorkspacePREvent e ON e.batchId = d.id
            WHERE d.id = ${source.deliveryId ?? null} AND d.sessionId = s.id AND d.workspaceId = s.workspaceId
              AND e.prId = pr.id) AS delivered
        FROM AgentSession s JOIN WorkspacePR pr ON pr.workspaceId = s.workspaceId
        WHERE s.id = ${id} AND pr.detachedAt IS NULL
      ), related AS (
        SELECT id, state FROM linked WHERE CASE
          WHEN workspacePrId IS NOT NULL THEN id = workspacePrId
          WHEN EXISTS (SELECT 1 FROM linked WHERE delivered) THEN delivered
          WHEN EXISTS (SELECT 1 FROM linked WHERE mentioned) THEN mentioned
          ELSE ${source.prRelated ?? false} AND (state NOT IN ('MERGED', 'CLOSED')
            OR NOT EXISTS (SELECT 1 FROM linked WHERE state NOT IN ('MERGED', 'CLOSED')))
        END
      )
      UPDATE AgentSession SET actionTurnId = ${source.turnId},
        actionSourceHash = ${source.sourceHash}, inferredAction = json(${reply}),
        attentionDismissal = NULL,
        actionContext = json_object('sourceMessageId', ${source.sourceMessageId},
          'prIds', json((SELECT json_group_array(id) FROM related)))
      WHERE id = ${id} AND ${actionEligible}
        AND (${reply} IS NOT NULL OR NOT EXISTS (SELECT 1 FROM related WHERE state IN ('MERGED','CLOSED')))
    `;
    return written === 1;
  }

  // Stop cancels pending classification. A discarded job can release only its
  // own reservation. Neither can erase an action already shown to the user.
  async releaseAction(id: string, turnId?: string) {
    await prisma.$executeRaw`
      UPDATE AgentSession SET actionTurnId = NULL, actionSourceHash = NULL, actionContext = NULL
      WHERE id = ${id} AND inferredAction IS NULL AND actionTurnId IS NOT NULL
        AND actionTurnId = COALESCE(${turnId ?? null}, actionTurnId)
    `;
  }

  // Only retire the published turn the person saw. Reloading a transcript can
  // change the message ID, and a later turn may ask exactly the same question.
  async dismissInferredAction(id: string, turnId: string) {
    const written = await prisma.$executeRaw`
      UPDATE AgentSession SET actionTurnId = NULL, actionSourceHash = NULL,
        actionContext = NULL, inferredAction = NULL
      WHERE id = ${id} AND actionTurnId = ${turnId} AND inferredAction IS NOT NULL
    `;
    return written === 1;
  }

  // Hide exactly the turn the user saw. Retaining it allows undo without
  // reconstructing a transcript or trusting client-supplied message text.
  // Keep one prior dismissal so undoing a new review leaves an old reply hidden.
  async markAttentionDone(id: string, turnId: string | null, key: string | null, token: string) {
    const written = await prisma.$executeRaw`
      UPDATE AgentSession SET attentionDismissal = json_object(
        'token', ${token}, 'turnId', actionTurnId, 'key', ${key},
        'previous', json_remove(attentionDismissal, '$.previous', '$.token'))
      WHERE id = ${id} AND ${actionEligible}
        AND (actionTurnId IS ${turnId} OR
          (${turnId} IS NULL AND actionTurnId = json_extract(attentionDismissal, '$.turnId')))
        AND (${turnId} IS NULL OR inferredAction IS NOT NULL)
    `;
    return written === 1;
  }

  async undoAttentionDone(id: string, token: string) {
    const written = await prisma.$executeRaw`
      UPDATE AgentSession SET attentionDismissal = json_extract(attentionDismissal, '$.previous')
      WHERE id = ${id} AND json_extract(attentionDismissal, '$.token') = ${token}
    `;
    return written === 1;
  }

  async reconcileAction(id: string, target?: SessionActionTarget) {
    // On matching rehydration retarget both the pending write and a published
    // action. A different prompt or reply retires the nonce irreversibly.
    const hash = target?.sourceHash ?? null;
    const messageId = target?.sourceMessageId ?? null;
    const written = await prisma.$executeRaw`
      UPDATE AgentSession SET
        actionTurnId = CASE WHEN actionSourceHash = ${hash} THEN actionTurnId END,
        actionSourceHash = CASE WHEN actionSourceHash = ${hash} THEN actionSourceHash END,
        actionContext = CASE WHEN actionSourceHash = ${hash}
          THEN json_set(actionContext, '$.sourceMessageId', ${messageId}) END,
        inferredAction = CASE WHEN actionSourceHash = ${hash} AND inferredAction IS NOT NULL
          THEN json_set(inferredAction, '$.sourceMessageId', ${messageId}) END
      WHERE id = ${id} AND actionTurnId IS NOT NULL
        AND (actionSourceHash IS NOT ${hash} OR json_extract(actionContext,'$.sourceMessageId') IS NOT ${messageId})
    `;
    return written === 1;
  }

  async acceptAction(
    id: string,
    source: SessionActionSource,
    action: NonNullable<SessionSummary['inferredAction']>
  ) {
    const { kind, text, timestamp } = action;
    const written = await prisma.$executeRaw`
      UPDATE AgentSession SET inferredAction = CASE WHEN ${kind} = 'reply'
        THEN json_set(inferredAction, '$.text', ${text})
        ELSE json_object('kind', ${kind}, 'text', ${text},
          'sourceMessageId', json_extract(actionContext,'$.sourceMessageId'), 'timestamp', ${timestamp}) END
      WHERE id = ${id} AND actionTurnId = ${source.turnId} AND actionSourceHash = ${source.sourceHash}
        AND ${actionEligible}
        AND (json_extract(inferredAction, '$.kind') = 'reply' OR
          (inferredAction IS NULL AND ${kind} != 'reply' AND NOT EXISTS (SELECT 1 FROM WorkspacePR WHERE workspaceId = AgentSession.workspaceId
            AND id IN (SELECT value FROM json_each(AgentSession.actionContext, '$.prIds'))
            AND state IN ('MERGED','CLOSED'))))
    `;
    return written === 1;
  }

  findWorkspaceMetadataContext(id: string) {
    return prisma.agentSession.findUnique({
      where: { id },
      select: { workspaceId: true, provider: true, codexAccountId: true, claudeAccountId: true },
    });
  }

  findConfigSnapshotState(id: string) {
    return prisma.agentSession.findUnique({
      where: { id },
      select: { model: true, providerSessionId: true, providerMetadata: true, updatedAt: true },
    });
  }

  async findWorkspaceIdForSession(id: string, tx: Prisma.TransactionClient = prisma) {
    const session = await tx.agentSession.findUnique({
      where: { id },
      select: { workspaceId: true },
    });
    return session?.workspaceId ?? null;
  }

  async findDispatchWorkspace(id: string) {
    // Drive the lookup from the session PK. A nested Prisma select takes two queries,
    // and the inverse relation filter scans Workspace for a matching session.
    const rows = await prisma.$queryRaw<AgentSessionRecordWithWorkspace['workspace'][]>`
      SELECT w.status, w.worktreePath, w.initErrorMessage, w.archiveIncomplete
      FROM AgentSession AS s JOIN Workspace AS w ON w.id = s.workspaceId
      WHERE s.id = ${id}
    `;
    return rows[0] ?? null;
  }

  findById(id: string): Promise<AgentSessionRecordWithWorkspace | null> {
    return prisma.agentSession.findUnique({
      where: { id },
      include: { workspace: { select: sessionWorkspaceSelect } },
    });
  }

  findByIds(ids: string[]): Promise<AgentSessionRecord[]> {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }

    return prisma.agentSession.findMany({
      where: {
        id: { in: ids },
      },
    });
  }

  async findExistingBackupSessionIds(tx: Prisma.TransactionClient, ids: readonly string[]) {
    const existing = new Set<string>();
    const unique = [...new Set(ids)];
    for (let index = 0; index < unique.length; index += 100) {
      const rows = await tx.agentSession.findMany({
        where: { id: { in: unique.slice(index, index + 100) } },
        select: { id: true },
      });
      for (const row of rows) {
        existing.add(row.id);
      }
    }
    return existing;
  }

  findByWorkspaceId(
    workspaceId: string,
    filters?: AgentSessionFilters
  ): Promise<AgentSessionSummaryRecord[]> {
    const where: Prisma.AgentSessionWhereInput = {
      workspaceId,
      ...(filters?.hidePendingProviderHistory
        ? { workflow: { not: PENDING_PROVIDER_HISTORY_WORKFLOW } }
        : {}),
    };

    if (filters?.status) {
      where.status = filters.status;
    }

    if (filters?.provider) {
      where.provider = filters.provider;
    }

    return prisma.agentSession.findMany({
      where,
      omit: { providerMetadata: true },
      take: filters?.limit,
      orderBy: { createdAt: 'asc' },
    });
  }

  update(id: string, data: UpdateAgentSessionInput): Promise<AgentSessionRecord> {
    const update = {
      where: {
        id,
        ...(data.workflow !== undefined
          ? { workflow: { not: PENDING_PROVIDER_HISTORY_WORKFLOW } }
          : {}),
      },
      data: toAgentSessionUpdateData(data),
    };
    if (data.providerSessionId === undefined && data.provider === undefined) {
      return prisma.agentSession.update(update);
    }
    return prisma.$transaction(async (tx) => {
      const previous = await tx.agentSession.findUniqueOrThrow({
        where: { id },
        select: { providerSessionId: true },
      });
      const session = await tx.agentSession.update(update);
      if (previous.providerSessionId === null && session.providerSessionId) {
        await pinFirstConversation(tx, session);
      }
      await reviewPromptBindings(tx, id, promptBinding(session));
      return session;
    });
  }

  async updateIfStatus(
    id: string,
    data: UpdateAgentSessionInput,
    allowedStatuses: SessionStatus[]
  ): Promise<number> {
    if (allowedStatuses.length === 0) {
      return 0;
    }

    const result = await prisma.agentSession.updateMany({
      where: {
        id,
        status: { in: allowedStatuses },
      },
      data: toAgentSessionUpdateData(data),
    });

    return result.count;
  }

  async updateIfProviderIdentity(
    id: string,
    expected: ProviderIdentityExpectation,
    data: Omit<UpdateAgentSessionInput, 'providerSessionId'>
  ): Promise<number> {
    const result = await prisma.agentSession.updateMany({
      where: {
        id,
        providerSessionId: expected.providerSessionId,
        updatedAt: expected.updatedAt,
        providerMetadata: { equals: expected.providerMetadata ?? Prisma.AnyNull },
      },
      data: toAgentSessionUpdateData({ ...data, providerSessionId: undefined }),
    });
    return result.count;
  }

  async rolloverProviderIdentity(
    id: string,
    input: ProviderIdentityRolloverInput
  ): Promise<number> {
    return prisma.$transaction(async (tx) => {
      const result = await tx.agentSession.updateMany({
        where: {
          id,
          providerSessionId: input.previousProviderSessionId,
          updatedAt: input.expectedUpdatedAt,
          providerMetadata: { equals: input.expectedProviderMetadata ?? Prisma.AnyNull },
        },
        data: {
          providerSessionId: input.providerSessionId,
          providerMetadata: input.providerMetadata,
          actionTurnId: null,
          actionSourceHash: null,
          attentionDismissal: Prisma.DbNull,
          actionContext: Prisma.DbNull,
          inferredAction: Prisma.DbNull,
        },
      });
      if (result.count) {
        await reviewPromptBindings(tx, id);
      }
      return result.count;
    });
  }

  delete(id: string): Promise<AgentSessionRecord> {
    return prisma.agentSession.delete({ where: { id } });
  }

  findWithPid(): Promise<AgentSessionRecord[]> {
    return prisma.agentSession.findMany({
      where: {
        providerProcessPid: { not: null },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * The unarchived workspace holding the most session slots, as the limit
   * counts them: with or without a process. Null when none holds a slot.
   */
  async findBusiestWorkspaceSlots(): Promise<BusiestWorkspaceSlots | null> {
    const [busiest] = await prisma.agentSession.groupBy({
      by: ['workspaceId'],
      where: {
        ...sessionSlotWhere(),
        workspace: { status: { not: WorkspaceStatus.ARCHIVED } },
      },
      _count: { _all: true },
      // Ties go to the lowest ID, so a polled view doesn't flip between workspaces.
      orderBy: [{ _count: { workspaceId: 'desc' } }, { workspaceId: 'asc' }],
      take: 1,
    });
    return busiest ? { workspaceId: busiest.workspaceId, slotCount: busiest._count._all } : null;
  }

  async recoverStaleRunning(): Promise<number> {
    const result = await prisma.agentSession.updateMany({
      where: {
        status: SessionStatus.RUNNING,
        runtimeOwnerId: null,
        runtimeBlockReason: null,
      },
      // A legacy PID is still ownership evidence even after repairing the status.
      data: { status: SessionStatus.IDLE },
    });

    return result.count;
  }

  async runWorkspaceAcquisition<T>(workspaceId: string, operation: () => Promise<T>): Promise<T> {
    const prev = this.workspaceAcquisitionQueue.get(workspaceId) ?? Promise.resolve();
    const current = prev
      .catch(() => {
        /* swallow so previous failure doesn't block queue */
      })
      .then(operation);
    this.workspaceAcquisitionQueue.set(workspaceId, current);
    try {
      return await current;
    } finally {
      if (this.workspaceAcquisitionQueue.get(workspaceId) === current) {
        this.workspaceAcquisitionQueue.delete(workspaceId);
      }
    }
  }

  private async isWorkspaceAtCapacity(
    data: Pick<CreateLimitedAgentSessionInput, 'workspaceId' | 'maxSessions'>,
    db: Prisma.TransactionClient,
    replacing?: string
  ): Promise<boolean> {
    const where = {
      ...workspaceSessionSlotWhere(data.workspaceId),
      ...(replacing ? { id: { not: replacing } } : {}),
    };
    if ((await db.agentSession.count({ where })) < data.maxSessions) {
      return false;
    }
    const reservations = await db.agentSession.findMany({
      where: { ...where, workflow: PENDING_PROVIDER_HISTORY_WORKFLOW },
      select: { id: true, providerMetadata: true, updatedAt: true },
    });
    let released = false;
    for (const reservation of reservations) {
      if (!(await hasLiveHistoryAttachOwner(reservation.providerMetadata))) {
        const result = await db.agentSession.updateMany({
          where: {
            id: reservation.id,
            workflow: PENDING_PROVIDER_HISTORY_WORKFLOW,
            updatedAt: reservation.updatedAt,
          },
          data: {
            status: SessionStatus.FAILED,
            providerMetadata: withoutHistoryAttachOwner(reservation.providerMetadata),
          },
        });
        released ||= result.count > 0;
      }
    }
    return !released || (await db.agentSession.count({ where })) >= data.maxSessions;
  }

  private async doCreateWithinWorkspaceLimit(
    data: CreateLimitedAgentSessionInput
  ): Promise<LimitedAgentSessionCreation> {
    if (await this.isWorkspaceAtCapacity(data, prisma)) {
      return { outcome: 'limit_reached' };
    }

    const text = data.initialMessage?.trim();
    if (text) {
      return prisma.$transaction(async (tx) => {
        const session = await this.create(data, tx);
        await admitInitial(tx, {
          sessionId: session.id,
          workspaceId: data.workspaceId,
          message: {
            id: `initial-session-${session.id}`,
            text,
            timestamp: new Date().toISOString(),
            settings: {
              selectedModel: data.model,
              reasoningEffort: data.reasoningEffort ?? null,
              thinkingEnabled: false,
              planModeEnabled: data.planModeEnabled ?? false,
            },
          },
        });
        return { outcome: 'created' as const, session };
      });
    }
    const session = await this.create(data);
    return { outcome: 'created', session };
  }
}

export const agentSessionAccessor: AgentSessionAccessor = new PrismaAgentSessionAccessor();

const runtimeSelect = {
  providerProcessPid: true,
  runtimeOwnerId: true,
  runtimeIncarnationId: true,
  runtimeGroupId: true,
  runtimeStartedAt: true,
  runtimeBlockReason: true,
} satisfies Prisma.AgentSessionSelect;

type RuntimeRecord = Prisma.AgentSessionGetPayload<{ select: typeof runtimeSelect }>;
const vacant: RuntimeRecord = {
  providerProcessPid: null,
  runtimeOwnerId: null,
  runtimeIncarnationId: null,
  runtimeGroupId: null,
  runtimeStartedAt: null,
  runtimeBlockReason: null,
};

/** Every transition is conditional, including an exit arriving after a replacement. */
export const runtimeOwnerAccessor = {
  list() {
    return prisma.agentSession.findMany({
      where: {
        OR: [
          { providerProcessPid: { not: null } },
          { runtimeOwnerId: { not: null } },
          { runtimeIncarnationId: { not: null } },
          { runtimeGroupId: { not: null } },
          { runtimeStartedAt: { not: null } },
          { runtimeBlockReason: { not: null } },
        ],
      },
      select: { id: true },
    });
  },
  read(id: string) {
    return prisma.agentSession.findUniqueOrThrow({ where: { id }, select: runtimeSelect });
  },
  async reserve(id: string, runtimeOwnerId: string, runtimeIncarnationId: string) {
    const change = await prisma.agentSession.updateMany({
      where: { id, ...vacant },
      data: { runtimeOwnerId, runtimeIncarnationId },
    });
    return change.count === 1;
  },
  async register(
    id: string,
    runtimeOwnerId: string,
    runtimeIncarnationId: string,
    runtimeGroupId: number | null,
    runtimeStartedAt: string | null
  ) {
    const change = await prisma.agentSession.updateMany({
      where: { id, ...vacant, runtimeOwnerId, runtimeIncarnationId },
      data: { runtimeGroupId, runtimeStartedAt },
    });
    return change.count === 1;
  },
  async release(id: string, runtimeOwnerId: string, runtimeIncarnationId: string) {
    const change = await prisma.agentSession.updateMany({
      where: { id, runtimeOwnerId, runtimeIncarnationId },
      data: vacant,
    });
    return change.count === 1;
  },
  async block(id: string, expected: RuntimeRecord, reason: string) {
    await prisma.agentSession.updateMany({
      where: { id, ...expected },
      data: { runtimeBlockReason: reason, status: SessionStatus.FAILED },
    });
  },
};
