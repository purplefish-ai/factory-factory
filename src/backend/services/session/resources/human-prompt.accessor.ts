import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/backend/db';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { type PromptRecovery, promptRecoverySchema } from '@/shared/schemas/prompt-recovery.schema';
import { AttachmentSchema, ChatSettingsSchema } from '@/shared/websocket/chat-message.schema';
import { type AgentSession, type HumanSubmission, Prisma } from '@prisma-gen/client';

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
    take: 100,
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
  created: ReadonlySet<string>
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
      await tx.humanSubmission.create({
        data: {
          ...row,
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
  const { count } = await tx.promptAuthority.updateMany({
    where: { ...input, hold: { in: ['archive', 'restore', 'authority'] } },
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
  const hold = reason === 'stop' && prior.hold ? prior.hold : reason;
  await tx.promptAuthority.update({
    where: { sessionId },
    data: { generation, hold, revision: { increment: 1 } },
  });
  await tx.humanSubmission.updateMany({
    where: { sessionId, disposition: 'queued' },
    data: {
      ...(reason === 'stop' ? { disposition: 'cancelled' } : { generation }),
      revision: { increment: 1 },
    },
  });
}

export async function finishPromptStop(sessionId: string) {
  await prisma.promptAuthority.updateMany({
    where: { sessionId, hold: 'stop' },
    data: { hold: null, revision: { increment: 1 } },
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
    await tx.promptAuthority.update({
      where: { sessionId: key.sessionId },
      data: { revision: { increment: 1 } },
    });
    return 'cancelled';
  });
}

export type Decision = {
  sessionId: string;
  id: string;
  revision: number;
  action: 'continue' | 'resend';
};
export function unresolvedAttempts(tx: Tx, sessionId: string) {
  return tx.promptAttempt.findMany({
    where: { sessionId, outcome: 'unknown', decision: null, submissions: { some: {} } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { submissions: { orderBy: { position: 'asc' } } },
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
          position: original.position,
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
