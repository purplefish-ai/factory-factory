import { z } from 'zod';
import { prisma } from '@/backend/db';
import { agentEventPayloadSchema, type AgentEventPayload } from '@/shared/agent-runtime';
import type { Prisma } from '@prisma-gen/client';
import { isSlackVerificationRoot, isSlackVerificationText } from './slack-verification';

const eventIds = z.array(z.object({ id: z.string() }));
type SlackVerificationTarget = {
  connectionId: string;
  workspaceId: string;
  appId: string;
  channelId: string;
  messageTs: string;
};

/** Holds message identity past event expiry, without retaining the challenge text. */
export async function recordSlackVerificationTarget(
  tx: Prisma.TransactionClient,
  connectionId: string,
  payload: AgentEventPayload
) {
  if (!(isSlackVerificationRoot(payload) && isSlackVerificationText(payload.text))) {
    return;
  }
  const target: SlackVerificationTarget = {
    connectionId,
    workspaceId: payload.workspaceId,
    appId: payload.appId,
    channelId: payload.channelId,
    messageTs: payload.eventTs,
  };
  await tx.agentSlackVerificationTarget.upsert({
    where: { connectionId_workspaceId_appId_channelId_messageTs: target },
    create: target,
    update: {},
  });
}

/** Check the evidence and any legacy payload in one read snapshot during retention. */
export function isRecordedSlackVerificationTarget(
  connectionId: string,
  {
    workspaceId,
    appId,
    channelId,
    messageTs,
  }: Extract<AgentEventPayload, { action: 'reaction_added' }>
) {
  const target = { connectionId, workspaceId, appId, channelId, messageTs };
  return prisma.$transaction(async (tx) => {
    const recorded = await tx.agentSlackVerificationTarget.findUnique({
      where: { connectionId_workspaceId_appId_channelId_messageTs: target },
      select: { connectionId: true },
    });
    return recorded !== null || (await hasLegacyVerificationPayload(tx, target));
  });
}

async function hasLegacyVerificationPayload(
  tx: Prisma.TransactionClient,
  target: SlackVerificationTarget
) {
  const rows = eventIds.parse(
    await tx.$queryRaw`
    SELECT id FROM AgentEvent
    WHERE connectionId = ${target.connectionId}
      AND CASE WHEN json_valid(payload, 9) THEN
        json_extract(payload, '$.action') = 'message'
        AND json_extract(payload, '$.actorType') = 'HUMAN'
        AND json_extract(payload, '$.subtype') IS NULL
        AND json_extract(payload, '$.threadTs') IS NULL
        AND json_extract(payload, '$.workspaceId') = ${target.workspaceId}
        AND json_extract(payload, '$.appId') = ${target.appId}
        AND json_extract(payload, '$.channelId') = ${target.channelId}
        AND json_extract(payload, '$.eventTs') = ${target.messageTs}
      ELSE 0 END
    ORDER BY observedAt, id LIMIT 5
  `
  );
  if (rows.length === 0) {
    return false;
  }
  const events = await tx.agentEvent.findMany({
    where: { id: { in: rows.map(({ id }) => id) } },
    select: { payload: true },
  });
  return events.some(({ payload: candidate }) => {
    const parsed = agentEventPayloadSchema.safeParse(candidate);
    return (
      parsed.success &&
      isSlackVerificationRoot(parsed.data) &&
      isSlackVerificationText(parsed.data.text)
    );
  });
}
