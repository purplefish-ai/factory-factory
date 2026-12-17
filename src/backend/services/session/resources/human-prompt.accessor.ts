import { createHash } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/backend/db';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { sessionLaunchSettingsSchema } from '@/shared/session-launch';
import { AttachmentSchema, ChatSettingsSchema } from '@/shared/websocket/chat-message.schema';
import type { AgentSession, HumanSubmission, Prisma } from '@prisma-gen/client';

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

export async function admitInitial(
  tx: Tx,
  input: Pick<Submission, 'sessionId' | 'message'> & { workspaceId: string }
) {
  const { workspaceId, sessionId, message } = input;
  const session = await tx.agentSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: { workspaceId: true, workflow: true, providerMetadata: true, model: true },
  });
  if (
    session.workspaceId !== workspaceId ||
    session.workflow === 'event-agent' ||
    ![`initial-workspace-${workspaceId}`, `initial-session-${sessionId}`].includes(message.id)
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
