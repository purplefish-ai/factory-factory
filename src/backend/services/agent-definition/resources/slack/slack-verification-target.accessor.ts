import { z } from 'zod';
import { prisma } from '@/backend/db';
import { agentEventPayloadSchema, type AgentEventPayload } from '@/shared/agent-runtime';
import { isSlackVerificationText } from './slack-verification';

const eventIds = z.array(z.object({ id: z.string() }));

/** A test message remains a test even if it was edited in Slack after capture. */
export async function isRecordedSlackVerificationTarget(
  connectionId: string,
  payload: Extract<AgentEventPayload, { action: 'reaction_added' }>
) {
  const rows = eventIds.parse(
    await prisma.$queryRaw`
    SELECT id FROM AgentEvent
    WHERE connectionId = ${connectionId}
      AND json_extract(payload, '$.action') = 'message'
      AND json_extract(payload, '$.workspaceId') = ${payload.workspaceId}
      AND json_extract(payload, '$.appId') = ${payload.appId}
      AND json_extract(payload, '$.channelId') = ${payload.channelId}
      AND json_extract(payload, '$.eventTs') = ${payload.messageTs}
    ORDER BY observedAt, id LIMIT 5
  `
  );
  if (rows.length === 0) {
    return false;
  }
  const events = await prisma.agentEvent.findMany({
    where: { id: { in: rows.map(({ id }) => id) } },
    select: { payload: true },
  });
  return events.some(({ payload: candidate }) => {
    const parsed = agentEventPayloadSchema.safeParse(candidate);
    return (
      parsed.success &&
      parsed.data.provider === 'SLACK' &&
      parsed.data.action === 'message' &&
      isSlackVerificationText(parsed.data.text)
    );
  });
}
