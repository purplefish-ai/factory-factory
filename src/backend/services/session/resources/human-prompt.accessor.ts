import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ApplicationError } from '@/backend/lib/application-error';
import type { QueuedMessage } from '@/shared/acp-protocol';
import type { ProviderSource } from '@/shared/acp-protocol/runtime-observation';
import { type PromptRecovery, promptRecoverySchema } from '@/shared/schemas/prompt-recovery.schema';
import { sessionLaunchSettingsSchema } from '@/shared/session-launch';
import { AttachmentSchema, ChatSettingsSchema } from '@/shared/websocket/chat-message.schema';
import { type AgentSession, type HumanSubmission, Prisma } from '@prisma-gen/client';
import {
  cancelledFailure,
  nextFailure,
  readDeliveryHead,
  settledFailure,
  retryFailure,
  isDeliveryHold,
} from './prompt-delivery';

type Tx = Prisma.TransactionClient;
type Key = { sessionId: string; messageId: string };
export type Submission = {
  sessionId: string;
  message: QueuedMessage;
  generation: string;
  replaces?: string;
};
const payloadSchema = z.object({
  text: z.string().trim(),
  attachments: z.array(AttachmentSchema).default([]),
  voiceMode: z.boolean().default(false),
  settings: ChatSettingsSchema,
});

export function sessionAuthority(tx: Tx, sessionId: string) {
  return tx.promptAuthority.upsert({ where: { sessionId }, create: { sessionId }, update: {} });
}

export type InitialRequest = { id: string; digest: string };

// The reserved ID survives backup, settings changes and terminal outcomes.
// A fresh session suffix keeps identities distinct after explicit deletion.
export function initialSessionMessageId(sessionId: string, request?: InitialRequest) {
  return request
    ? `initial-create-${request.id}-${request.digest}-${sessionId}`
    : `initial-session-${sessionId}`;
}

export async function findInitialSession(
  workspaceId: string,
  request: InitialRequest,
  tx: Tx = prisma
) {
  const prior = await tx.humanSubmission.findFirst({
    where: {
      messageId: { startsWith: `initial-create-${request.id}-` },
      authority: { session: { workspaceId } },
    },
    select: { messageId: true, authority: { select: { session: true } } },
  });
  if (!prior) {
    return null;
  }
  const { session } = prior.authority;
  if (prior.messageId !== initialSessionMessageId(session.id, request)) {
    throw new ApplicationError(
      'CONFLICT',
      'Submission ID conflicts with an earlier initial request'
    );
  }
  return session;
}

export async function admitInitial(
  tx: Tx,
  input: Pick<Submission, 'sessionId' | 'message'> & {
    workspaceId: string;
    initialRequest?: InitialRequest;
  }
) {
  const { workspaceId, sessionId, message } = input;
  const session = await tx.agentSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: { workspaceId: true, workflow: true, providerMetadata: true, model: true },
  });
  if (
    session.workspaceId !== workspaceId ||
    session.workflow === 'event-agent' ||
    ![
      `initial-workspace-${workspaceId}`,
      initialSessionMessageId(sessionId, input.initialRequest),
    ].includes(message.id)
  ) {
    throw new Error('Invalid initial instruction owner');
  }
  const { generation } = await sessionAuthority(tx, sessionId);
  const launch = z
    .object({ launchSettings: sessionLaunchSettingsSchema })
    .safeParse(session.providerMetadata);
  const settings = launch.success ? launch.data.launchSettings : undefined;
  const result = await admit(tx, {
    sessionId,
    message: {
      ...message,
      settings: {
        ...message.settings,
        selectedModel: session.model,
        reasoningEffort: settings?.reasoningEffort ?? message.settings.reasoningEffort,
        planModeEnabled: settings?.planModeEnabled ?? message.settings.planModeEnabled,
      },
    },
    generation,
  });
  if (result !== 'inserted' && result !== 'duplicate') {
    throw new Error(`Initial prompt was not accepted (${result})`);
  }
  const row = await readSubmission(tx, { sessionId, messageId: message.id });
  if (!row) {
    throw new Error('Missing initial admission');
  }
  return row;
}

export function promptBinding(
  session: Pick<
    AgentSession,
    'provider' | 'providerSessionId' | 'codexAccountId' | 'claudeAccountId'
  >
) {
  const { provider, providerSessionId, codexAccountId, claudeAccountId } = session;
  return { provider, providerSessionId, codexAccountId, claudeAccountId };
}

function view(row: HumanSubmission) {
  const {
    sessionId,
    messageId,
    sequence,
    revision,
    disposition,
    attemptId,
    groupId,
    position,
    retryAt,
  } = row;
  const message: QueuedMessage = {
    ...payloadSchema.parse(row.submitted),
    settings: ChatSettingsSchema.parse(row.desired),
    timestamp: row.acceptedAt.toISOString(),
    id: messageId,
    durable: { revision, generation: row.generation, groupId },
  };
  return {
    sessionId,
    messageId,
    sequence,
    revision,
    disposition,
    attemptId,
    groupId,
    position,
    retryAt,
    message,
  };
}

export async function readSubmission(tx: Tx, key: Key) {
  const row = await tx.humanSubmission.findUnique({ where: { sessionId_messageId: key } });
  return row && view(row);
}

export function promptTransaction<T>(operation: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(operation);
}

export async function readQueue(tx: Tx, sessionId: string) {
  const authority = await tx.promptAuthority.findUnique({
    where: { sessionId },
    include: {
      submissions: {
        where: { disposition: 'queued' },
        orderBy: [{ position: 'asc' }, { sequence: 'asc' }],
      },
    },
  });
  return authority && { revision: authority.revision, rows: authority.submissions.map(view) };
}

export const DUE_SESSION_PAGE_SIZE = 100;
export async function dueSessions(cursor?: string) {
  const rows = await prisma.promptAuthority.findMany({
    where: {
      sessionId: cursor ? { gt: cursor } : undefined,
      hold: null,
      session: { workspace: { status: 'READY', archiveIncomplete: false } },
      submissions: {
        some: { disposition: 'queued', OR: [{ retryAt: null }, { retryAt: { lte: new Date() } }] },
      },
      attempts: { none: { outcome: 'unknown', decision: null, submissions: { some: {} } } },
    },
    select: { sessionId: true },
    orderBy: { sessionId: 'asc' },
    take: DUE_SESSION_PAGE_SIZE,
  });
  return rows.map((row) => row.sessionId);
}

export async function exportPrompts(tx: Tx) {
  const rows = await tx.promptAuthority.findMany({
    orderBy: { sessionId: 'asc' },
    include: {
      submissions: { orderBy: { sequence: 'asc' } },
      attempts: { orderBy: { createdAt: 'asc' } },
    },
  });
  return promptRecoverySchema.parse({
    version: 1,
    sessions: rows.map(({ sessionId, revision, hold, submissions, attempts }) => ({
      sessionId,
      revision,
      hold,
      submissions: submissions.map(
        ({
          sessionId: _session,
          generation: _generation,
          sequence: _sequence,
          acceptedAt,
          retryAt,
          ...row
        }) => ({
          ...row,
          acceptedAt: acceptedAt.toISOString(),
          retryAt: retryAt?.toISOString() ?? null,
        })
      ),
      attempts: attempts.map(
        ({
          sessionId: _session,
          generation: _generation,
          runtimeId: _runtime,
          createdAt,
          binding,
          ...row
        }) => {
          const { source: _source, ...identity } = z.record(z.string(), z.json()).parse(binding);
          return { ...row, binding: identity, createdAt: createdAt.toISOString() };
        }
      ),
    })),
  });
}

export async function restorePrompts(
  tx: Tx,
  section: PromptRecovery | undefined,
  created: ReadonlySet<string>,
  accounts?: { codex: ReadonlyMap<string, string>; claude: ReadonlyMap<string, string> }
) {
  for (const { sessionId, revision, hold, submissions, attempts } of section?.sessions ?? []) {
    if (!created.has(sessionId)) {
      continue;
    }
    const generation = randomUUID();
    await tx.promptAuthority.create({
      data: {
        sessionId,
        generation,
        revision: revision + 1,
        hold: hold === 'archive' ? 'archive' : 'restore',
      },
    });
    for (const row of attempts) {
      await tx.promptAttempt.create({
        data: {
          ...row,
          sessionId,
          runtimeId: 'retired',
          generation: 'retired',
          createdAt: new Date(row.createdAt),
        },
      });
    }
    for (const row of submissions) {
      // Only explicit restore mappings prove identity. Keep any unmatched ID
      // so a different account continues to block resumption.
      const { codexAccountId, claudeAccountId } = row.binding;
      await tx.humanSubmission.create({
        data: {
          ...row,
          binding: {
            ...row.binding,
            codexAccountId:
              codexAccountId && (accounts?.codex.get(codexAccountId) ?? codexAccountId),
            claudeAccountId:
              claudeAccountId && (accounts?.claude.get(claudeAccountId) ?? claudeAccountId),
          },
          sessionId,
          generation,
          acceptedAt: new Date(row.acceptedAt),
          retryAt: row.retryAt ? new Date(row.retryAt) : null,
        },
      });
    }
  }
}

export async function resumeAuthority(
  tx: Tx,
  input: { sessionId: string; generation: string; revision: number }
) {
  if (!(await reviewPromptBindings(tx, input.sessionId))) {
    return 'blocked';
  }
  const { count } = await tx.promptAuthority.updateMany({
    // An interrupted stop already cancelled the waiting set. The explicit
    // decision clears only its hold after the caller verifies runtime ownership.
    where: { ...input, hold: { in: ['archive', 'restore', 'authority', 'stop'] } },
    data: { hold: null, revision: { increment: 1 } },
  });
  return count ? 'resolved' : 'stale';
}

export async function revoke(
  tx: Tx,
  sessionId: string,
  reason: 'stop' | 'archive' | 'delete' | 'authority' | 'restore'
) {
  const exists = await tx.agentSession.findUnique({
    where: { id: sessionId },
    select: { id: true },
  });
  if (!exists) {
    return;
  }
  const prior = await sessionAuthority(tx, sessionId);
  const generation = randomUUID();
  const hold = reason === 'stop' && prior.hold && !isDeliveryHold(prior.hold) ? prior.hold : reason;
  await tx.promptAuthority.update({
    where: { sessionId },
    data: {
      generation,
      hold,
      revision: { increment: 1 },
      unusedProviderSessionId: null,
      replacementRevision: null,
      deliveryFailure: Prisma.DbNull,
    },
  });
  if (reason !== 'stop' && reason !== 'delete') {
    // Keep a still-claimed submission eligible for a later proven refusal
    // after explicit reauthorization. A preceding stop always wins.
    await tx.humanSubmission.updateMany({
      where: { sessionId, disposition: 'claimed', generation: prior.generation },
      data: { generation, revision: { increment: 1 } },
    });
  }
  await tx.humanSubmission.updateMany({
    where: { sessionId, disposition: 'queued' },
    data: {
      ...(reason === 'stop' ? { disposition: 'cancelled' } : { generation }),
      revision: { increment: 1 },
    },
  });
}

export function finishPromptStop(sessionId: string, generation: string, interrupted: string[]) {
  return promptTransaction(async (tx) => {
    const { count } = await tx.promptAuthority.updateMany({
      where: { sessionId, generation, hold: 'stop' },
      data: { hold: null, revision: { increment: 1 } },
    });
    if (!count || !interrupted.length) {
      return;
    }
    // Stop closes the human request without asserting receipt or replaying it.
    const closed = await tx.promptAttempt.updateManyAndReturn({
      where: { sessionId, id: { in: interrupted }, outcome: 'unknown', decision: null },
      data: { decision: 'stop', revision: { increment: 1 } },
      select: { id: true },
    });
    await tx.humanSubmission.updateMany({
      where: { sessionId, attemptId: { in: closed.map(({ id }) => id) }, disposition: 'claimed' },
      data: { disposition: 'closed', revision: { increment: 1 } },
    });
  });
}

export async function editQueuedPrompts(
  sessionId: string,
  requestedAt: number,
  settings: Partial<QueuedMessage['settings']>
) {
  return promptTransaction(async (tx) => {
    const rows = await tx.humanSubmission.findMany({
      where: { sessionId, disposition: 'queued', acceptedAt: { lte: new Date(requestedAt) } },
      select: { sequence: true, desired: true, revision: true },
    });
    if (!rows.length) {
      return false;
    }
    for (const { sequence, desired, revision } of rows) {
      await tx.humanSubmission.update({
        where: { sequence, revision, disposition: 'queued' },
        data: {
          desired: { ...ChatSettingsSchema.parse(desired), ...settings },
          revision: { increment: 1 },
        },
      });
    }
    await tx.promptAuthority.update({ where: { sessionId }, data: { revision: { increment: 1 } } });
    return true;
  });
}

export function cancelPrompt(key: Key, revision: number) {
  return promptTransaction(async (tx) => {
    const { count } = await tx.humanSubmission.updateMany({
      where: { ...key, revision, disposition: 'queued' },
      data: { disposition: 'cancelled', revision: { increment: 1 } },
    });
    if (!count) {
      const current = await readSubmission(tx, key);
      return current?.disposition === 'claimed' ? 'already_started' : 'stale';
    }
    const current = await sessionAuthority(tx, key.sessionId);
    await tx.promptAuthority.update({
      where: { sessionId: key.sessionId },
      data: {
        revision: { increment: 1 },
        ...(cancelledFailure(current.deliveryFailure, key.messageId) && {
          ...(isDeliveryHold(current.hold) && { hold: null }),
          deliveryFailure: Prisma.DbNull,
        }),
      },
    });
    return 'cancelled';
  });
}

export type Decision = {
  generation: string;
  sessionId: string;
  id: string;
  revision: number;
  action: 'continue' | 'resend';
};
export function unresolvedAttempts(tx: Tx, sessionId: string) {
  return tx.promptAttempt.findMany({
    where: { sessionId, outcome: 'unknown', decision: null, submissions: { some: {} } },
    // Resolve the parent turn before its steering, even across wall-clock changes.
    orderBy: [{ mode: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    include: { submissions: { orderBy: [{ position: 'asc' }, { sequence: 'asc' }] } },
  });
}

export async function resolveAttempt(tx: Tx, input: Decision) {
  const { sessionId, id, revision, action } = input;
  const attempts = await unresolvedAttempts(tx, sessionId);
  const attempt = attempts.find((row) => row.id === id);
  if (!attempt || attempt.revision !== revision) {
    return 'stale';
  }
  const authority = await sessionAuthority(tx, sessionId);
  if (authority.generation !== input.generation) {
    return 'stale';
  }
  if (attempt !== attempts[0] || authority.hold) {
    return 'blocked';
  }
  if (action === 'resend') {
    const waiting = await tx.humanSubmission.count({ where: { sessionId, disposition: 'queued' } });
    if (waiting + attempt.submissions.length > 100) {
      return 'full';
    }
  }
  await tx.promptAttempt.update({
    where: { sessionId_id: { sessionId, id }, revision, decision: null, outcome: 'unknown' },
    data: { decision: action, revision: { increment: 1 } },
  });
  await tx.humanSubmission.updateMany({
    where: { sessionId, attemptId: id },
    data: { disposition: 'closed', revision: { increment: 1 } },
  });
  if (action === 'resend') {
    for (const original of attempt.submissions) {
      await tx.humanSubmission.create({
        data: {
          sessionId,
          messageId: randomUUID(),
          // Negative positions reserve the front of the queue for explicit
          // resends, in decision order. Preserve a group's slot on another
          // resend. Its members retain their order via the acceptance sequence.
          position: original.groupId ? original.position : authority.revision - 2_147_483_648,
          replaces: original.messageId,
          groupId: id,
          generation: authority.generation,
          binding: original.binding ?? Prisma.JsonNull,
          submitted: payloadSchema.parse(original.submitted),
          fingerprint: original.fingerprint,
          desired: ChatSettingsSchema.parse(original.desired),
          acceptedAt: new Date(),
        },
      });
    }
  }
  await tx.promptAuthority.update({ where: { sessionId }, data: { revision: { increment: 1 } } });
  return 'resolved';
}

export async function admit(tx: Tx, input: Submission) {
  const { sessionId, generation, message, replaces } = input;
  const messageId = message.id;
  // Parsing also establishes canonical key order, including inside attachments.
  const submitted = payloadSchema.parse(message);
  const fingerprint = createHash('sha256').update(JSON.stringify(submitted)).digest('hex');
  const existing = await tx.humanSubmission.findUnique({
    where: { sessionId_messageId: { sessionId, messageId } },
    select: { fingerprint: true },
  });
  if (existing) {
    return existing.fingerprint === fingerprint ? 'duplicate' : 'conflict';
  }
  // A missing-ID replacement also reserves the missing original against late frames.
  const reserved = await tx.humanSubmission.findFirst({
    where: { sessionId, replaces: { in: replaces ? [messageId, replaces] : [messageId] } },
    select: { messageId: true },
  });
  if (reserved || replaces === messageId) {
    return 'conflict';
  }
  const authority = await sessionAuthority(tx, sessionId);
  if (authority.hold || authority.generation !== generation) {
    return 'stale';
  }
  if (replaces) {
    const original = await readSubmission(tx, { sessionId, messageId: replaces });
    if (original) {
      return 'conflict';
    }
  }
  const waiting = await tx.humanSubmission.count({
    where: { sessionId, disposition: { in: ['queued', 'claimed'] } },
  });
  if (waiting >= 100) {
    return 'full';
  }
  const session = await tx.agentSession.findUniqueOrThrow({
    where: { id: sessionId },
    include: { workspace: { select: { status: true, archiveIncomplete: true } } },
  });
  if (
    session.workspace.archiveIncomplete ||
    ['ARCHIVED', 'ARCHIVING'].includes(session.workspace.status)
  ) {
    return 'stale';
  }
  const { revision } = await tx.promptAuthority.update({
    where: { sessionId },
    data: { revision: { increment: 1 } },
  });
  await tx.humanSubmission.create({
    data: {
      sessionId,
      messageId,
      generation,
      fingerprint,
      acceptedAt: new Date(),
      submitted,
      desired: submitted.settings,
      binding: promptBinding(session),
      position: revision,
      replaces,
    },
  });
  return 'inserted';
}

export type CallMember = { kind: 'human' | 'pr' | 'mail'; id: string; revision: number };
export type SourceOwner = {
  bindAttempt(tx: Tx, sourceId: string, revision: number, attemptId: string): Promise<boolean>;
  applyDisposition?(attemptId: string, outcome: 'unknown' | 'received' | 'unsent'): Promise<void>;
};
export type PreparedCall = {
  owners?: SourceOwner[];
  sessionId: string;
  generation: string;
  source: ProviderSource;
  mode: 'turn' | 'steering';
  settings: QueuedMessage['settings'];
  digest: string;
  members: CallMember[];
  attemptId?: string;
  conversationId?: (provider: ProviderSource['provider'], storedId: string) => string;
};
export type DeliveryEvidence = {
  sessionId: string;
  source: ProviderSource;
} & (
  | { kind: 'COMPLETED' | 'CANCELLED' | 'FAILED' | 'injected' | 'promptRequired' | 'unknown' }
  | { kind: 'unsent'; retryAt: Date }
);

export async function hasMixedPRReceipt(sessionId: string, deliveryId: string) {
  const [row] = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT a.id FROM PromptAttempt a JOIN json_each(a.members) m
    WHERE a.sessionId=${sessionId} AND a.outcome='received'
      AND json_extract(m.value,'$.kind')='pr' AND json_extract(m.value,'$.id')=${deliveryId}
    LIMIT 1`;
  return !!row;
}

export function unsettledAttempts(tx: Tx, sessionId: string) {
  return tx.promptAttempt.findMany({
    where: { sessionId, outcome: 'unknown', decision: null },
    select: { id: true, mode: true, runtimeId: true },
  });
}

type PromptBinding = ReturnType<typeof promptBinding>;

/** Registration and pinning share the session owner's SQLite transaction.
 * Only the first transition from null may fill in a missing conversation ID.
 */
export async function pinFirstConversation(tx: Tx, session: AgentSession) {
  const current = promptBinding(session);
  await tx.humanSubmission.updateMany({
    where: {
      sessionId: session.id,
      disposition: 'queued',
      binding: { equals: { ...current, providerSessionId: null } },
    },
    data: { binding: current },
  });
}

export async function reviewPromptBindings(tx: Tx, sessionId: string, current?: PromptBinding) {
  const waiting = await tx.humanSubmission.findMany({
    where: { sessionId, disposition: 'queued' },
    select: { binding: true },
  });
  if (!waiting.length) {
    return true;
  }
  const actual =
    current ?? promptBinding(await tx.agentSession.findUniqueOrThrow({ where: { id: sessionId } }));
  if (waiting.every((row) => isDeepStrictEqual(row.binding, actual))) {
    return true;
  }
  const authority = await tx.promptAuthority.findUnique({ where: { sessionId } });
  if (authority && !authority.hold) {
    await revoke(tx, sessionId, 'authority');
  }
  return false;
}

export async function requiresExistingConversation(sessionId: string) {
  return !!(await prisma.humanSubmission.findFirst({
    where: {
      sessionId,
      disposition: { in: ['queued', 'claimed'] },
      authority: { session: { providerSessionId: { not: null } } },
    },
    select: { sequence: true },
  }));
}

async function selectMembers(
  tx: Tx,
  call: PreparedCall,
  current: ReturnType<typeof promptBinding>
) {
  const humans = call.members.filter((member) => member.kind === 'human');
  if (!humans.length || (call.mode === 'steering' && call.members.length !== 1)) {
    return null;
  }
  const rows = await tx.humanSubmission.findMany({
    where: {
      sessionId: call.sessionId,
      disposition: 'queued',
      ...(call.mode === 'steering' && { messageId: humans[0]?.id }),
    },
    orderBy: [{ position: 'asc' }, { sequence: 'asc' }],
    take: humans.length,
  });
  const now = new Date();
  if (
    rows.length !== humans.length ||
    !rows.every((row, i) => {
      const member = humans[i];
      return (
        row.messageId === member?.id &&
        row.revision === member.revision &&
        row.generation === call.generation &&
        row.groupId === rows[0]?.groupId &&
        (call.mode !== 'steering' || !row.groupId) &&
        (!row.retryAt || row.retryAt <= now) &&
        isDeepStrictEqual(row.binding, current)
      );
    })
  ) {
    return null;
  }
  return rows;
}

/** Call only inside the transaction owning all members of one provider invocation. */
export async function arm(
  tx: Tx,
  call: PreparedCall,
  active: (id: string) => boolean = () => false
): Promise<string | null> {
  const { sessionId, generation, source, mode, members, settings, digest } = call;
  const authority = await tx.promptAuthority.findUnique({
    where: { sessionId },
    include: {
      session: {
        include: {
          workspace: { select: { status: true, archiveIncomplete: true, worktreePath: true } },
        },
      },
    },
  });
  if (!authority || authority.hold || authority.generation !== generation) {
    return null;
  }
  const { session } = authority;
  if (!(await reviewPromptBindings(tx, sessionId, promptBinding(session)))) {
    return null;
  }
  const { workspace } = session;
  const allowed =
    workspace.status === 'READY' || (workspace.status === 'FAILED' && !!workspace.worktreePath);
  if (
    !allowed ||
    workspace.archiveIncomplete ||
    !!session.runtimeBlockReason ||
    (session.runtimeIncarnationId !== null &&
      session.runtimeIncarnationId !== source.runtimeIncarnationId) ||
    session.provider !== source.provider ||
    !session.providerSessionId
  ) {
    return null;
  }
  const conversation =
    call.conversationId?.(session.provider, session.providerSessionId) ?? session.providerSessionId;
  if (conversation !== source.providerSessionId) {
    return null;
  }
  const pending = await unsettledAttempts(tx, sessionId);
  if (
    pending.some(
      (item) =>
        mode !== 'steering' ||
        item.mode !== 'turn' ||
        !active(item.id) ||
        item.runtimeId !== source.runtimeIncarnationId
    )
  ) {
    return null;
  }
  const current = promptBinding(session);
  const rows = await selectMembers(tx, call, current);
  if (!rows) {
    return null;
  }
  const id = call.attemptId ?? randomUUID();
  await tx.promptAttempt.create({
    data: {
      sessionId,
      generation,
      id,
      mode,
      members,
      settings,
      digest,
      runtimeId: source.runtimeIncarnationId,
      binding: { ...current, source },
    },
  });
  const sources = members.filter((member) => member.kind !== 'human');
  for (const [index, member] of sources.entries()) {
    if (!(await call.owners?.[index]?.bindAttempt(tx, member.id, member.revision, id))) {
      throw new Error('External delivery claim changed before dispatch');
    }
  }
  const updated = await tx.humanSubmission.updateMany({
    where: {
      sessionId,
      disposition: 'queued',
      OR: rows.map((row) => ({ sequence: row.sequence, revision: row.revision })),
    },
    data: { disposition: 'claimed', attemptId: id, retryAt: null, revision: { increment: 1 } },
  });
  if (updated.count !== rows.length) {
    throw new Error('Prompt selection changed before dispatch');
  }
  await tx.promptAuthority.update({ where: { sessionId }, data: { revision: { increment: 1 } } });
  return id;
}

export async function observe(attemptId: string, evidence: DeliveryEvidence) {
  const { sessionId, kind, source } = evidence;
  if (kind === 'unknown') {
    return;
  } // The pre-send transaction already reserved this state.
  return promptTransaction(async (tx) => {
    const attempt = await tx.promptAttempt.findUnique({
      where: { sessionId_id: { sessionId, id: attemptId } },
    });
    if (
      attempt?.outcome !== 'unknown' ||
      attempt.runtimeId !== source.runtimeIncarnationId ||
      !isDeepStrictEqual(
        z.object({ source: z.unknown().optional() }).parse(attempt.binding).source,
        source
      )
    ) {
      return;
    }
    const unsent = kind === 'unsent' || kind === 'promptRequired';
    const updated = await tx.promptAttempt.updateMany({
      where: { sessionId, id: attemptId, revision: attempt.revision, outcome: 'unknown' },
      data: { evidence: kind, outcome: unsent ? 'unsent' : 'received', revision: { increment: 1 } },
    });
    if (!updated.count || attempt.decision) {
      return;
    }
    if (unsent) {
      const { generation } = await tx.promptAuthority.findUniqueOrThrow({ where: { sessionId } });
      await tx.humanSubmission.updateMany({
        where: { sessionId, attemptId, disposition: 'claimed', generation: { not: generation } },
        data: { disposition: 'cancelled', revision: { increment: 1 } },
      });
    }
    const updatedRows = await tx.humanSubmission.updateManyAndReturn({
      select: { messageId: true, revision: true, generation: true },
      where: { sessionId, attemptId, disposition: 'claimed' },
      data: {
        disposition: unsent ? 'queued' : 'settled',
        attemptId: unsent ? null : attemptId,
        retryAt: kind === 'unsent' ? evidence.retryAt : null,
        revision: { increment: 1 },
      },
    });
    const authority = await tx.promptAuthority.findUniqueOrThrow({ where: { sessionId } });
    await tx.promptAuthority.update({
      where: { sessionId },
      data: {
        revision: { increment: 1 },
        ...(!unsent && {
          unusedProviderSessionId: null,
          deliveryFailure: settledFailure(authority.deliveryFailure, attempt.members),
        }),
      },
    });
    return unsent ? updatedRows : undefined;
  });
}

export function recordPreparationFailure(key: Key, revision: number, retryAt: Date | null) {
  return promptTransaction(async (tx) => {
    const result = await tx.humanSubmission.updateMany({
      where: { ...key, revision, disposition: 'queued' },
      data: { disposition: retryAt ? 'queued' : 'rejected', retryAt, revision: { increment: 1 } },
    });
    if (result.count) {
      await tx.promptAuthority.update({
        where: { sessionId: key.sessionId },
        data: { revision: { increment: 1 } },
      });
    }
    return result.count === 1;
  });
}

/** Only an unchanged, unclaimed queue head is eligible for a safe retry. */
export function deferDelivery(
  sessionId: string,
  message: QueuedMessage,
  code: 'missing' | 'startup' | 'delivery'
) {
  return prisma.$transaction(async (tx) => {
    const current = await readDeliveryHead(tx, sessionId, message);
    if (!current) {
      return;
    }
    const { head, prior } = current;
    const { failure, delay } = nextFailure(prior, message.id, code);
    await tx.humanSubmission.update({
      where: { sequence: head.sequence, revision: head.revision, disposition: 'queued' },
      data: { retryAt: delay ? new Date(Date.now() + delay) : null },
    });
    await tx.promptAuthority.update({
      where: { sessionId },
      data: {
        hold: failure.state === 'paused' ? code : null,
        revision: { increment: 1 },
        replacementRevision: null,
        deliveryFailure: failure,
      },
    });
    return { delay, count: failure.count };
  });
}

// Only the adapter creating a brand-new conversation can grant this proof.
// A resumed conversation or a call outside the durable ledger invalidates it.
export async function recordConversation(
  sessionId: string,
  unusedProviderSessionId: string | null,
  tx: Tx = prisma
) {
  await tx.promptAuthority.updateMany({
    where: {
      sessionId,
      ...(unusedProviderSessionId ? { session: { providerSessionId: null } } : {}),
    },
    data: { unusedProviderSessionId },
  });
}

export async function replacementPermission(tx: Tx, sessionId: string, providerSessionId: string) {
  const authority = await tx.promptAuthority.findUnique({
    where: {
      sessionId,
      hold: null,
      session: { providerSessionId },
      submissions: { some: { disposition: 'queued' }, none: { disposition: 'claimed' } },
      attempts: { none: { outcome: 'unknown', decision: null } },
    },
    include: { session: true },
  });
  if (
    !authority ||
    !(await reviewPromptBindings(tx, sessionId, promptBinding(authority.session)))
  ) {
    return null;
  }
  if (authority.replacementRevision === authority.revision) {
    return { reason: 'requested' as const, revision: authority.revision };
  }
  if (
    authority.unusedProviderSessionId !== providerSessionId ||
    (await tx.promptAttempt.findFirst({
      where: { sessionId, outcome: { not: 'unsent' } },
      select: { id: true },
    }))
  ) {
    return null;
  }
  return { reason: 'unused' as const, revision: authority.revision };
}

export function checkReplacement(sessionId: string, providerSessionId: string) {
  return prisma.$transaction((tx) => replacementPermission(tx, sessionId, providerSessionId));
}

export async function rebindWaitingPrompts(tx: Tx, sessionId: string) {
  const session = await tx.agentSession.findUniqueOrThrow({ where: { id: sessionId } });
  await tx.humanSubmission.updateMany({
    where: { sessionId, disposition: 'queued' },
    data: { binding: promptBinding(session), retryAt: null, revision: { increment: 1 } },
  });
  // A second missing ID must pause, even if the replacement was never used.
  await tx.promptAuthority.update({
    where: { sessionId },
    data: { unusedProviderSessionId: null, replacementRevision: null, revision: { increment: 1 } },
  });
}

export async function resumeDelivery(
  tx: Tx,
  input: { sessionId: string; generation: string; revision: number; startNew?: boolean }
) {
  const { startNew, ...where } = input;
  const authority = await tx.promptAuthority.findUnique({ where });
  if (!authority?.hold) {
    return 'stale' as const;
  }
  if (
    !isDeliveryHold(authority.hold) ||
    (startNew && authority.hold !== 'missing') ||
    !(await reviewPromptBindings(tx, input.sessionId))
  ) {
    return 'blocked' as const;
  }

  await tx.promptAuthority.update({
    where,
    data: {
      hold: null,
      revision: { increment: 1 },
      replacementRevision: startNew ? input.revision + 1 : null,
      deliveryFailure: retryFailure(authority.deliveryFailure),
    },
  });
  return 'resolved' as const;
}
