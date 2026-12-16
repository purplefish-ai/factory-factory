import { z } from 'zod';
import { prisma } from '@/backend/db';
import { Prisma } from '@prisma-gen/client';
import { evaluationHistorySelect } from './agent-management-history.accessor';

const scanBudget = 200;
export const eventPositionSchema = z.strictObject({
  time: z.string(),
  id: z.string(),
  decisionId: z.string(),
});
export type EventPosition = z.infer<typeof eventPositionSchema>;
const candidates = z.array(eventPositionSchema.extend({ valid: z.coerce.boolean() }));

// A shared connection can generate many out-of-channel skips for a single
// event. Narrow that one event before applying the scan budget. This is only
// a candidate filter. Both endpoints validate the entire frozen evidence.
function forEvent(eventId: string) {
  return Prisma.sql`AND e.id = ${eventId}
    AND CASE WHEN json_valid(e.payload, 9) AND json_valid(v.configurationSnapshot, 9) THEN
      EXISTS (SELECT 1 FROM json_each(v.configurationSnapshot,
        CASE WHEN json_extract(e.payload, '$.provider') = 'SLACK'
          THEN '$.trigger.config.channelIds' ELSE '$.trigger.config.repositoryIds' END)
        WHERE value = coalesce(json_extract(e.payload, '$.channelId'), json_extract(e.payload, '$.repositoryId')))
    ELSE 0 END`;
}

// Sort project-owned keys before inspecting large JSON columns in the list.
// Keep a position for corrupt rows but never pass them to Prisma's decoder.
export function candidateQuery(projectId: string, eventId?: string, after?: EventPosition) {
  const time = eventId ? Prisma.sql`v.createdAt` : Prisma.sql`e.observedAt`;
  const boundary = after
    ? Prisma.sql`AND (${time}, e.id, v.id) < (${after.time}, ${after.id}, ${after.decisionId})`
    : Prisma.empty;
  return Prisma.sql`
    WITH page AS MATERIALIZED (
      SELECT ${time} AS stamp, e.id AS id, v.id AS decisionId
      FROM AgentDefinition d
      JOIN AgentEvaluation v ON v.agentDefinitionId = d.id
      JOIN AgentEvent e ON e.id = v.eventId AND e.connectionId = v.connectionId
      WHERE d.projectId = ${projectId} AND e.payload IS NOT NULL
        ${eventId ? forEvent(eventId) : Prisma.empty}
        ${boundary}
      ORDER BY stamp DESC, e.id DESC, v.id DESC LIMIT ${scanBudget + 1}
    )
    SELECT CAST(page.stamp AS TEXT) AS time, page.id, page.decisionId,
      json_valid(v.configurationSnapshot, 9) AND json_valid(e.payload, 9) AS valid
    FROM page
    JOIN AgentEvaluation v ON v.id = page.decisionId
    JOIN AgentEvent e ON e.id = page.id
    ORDER BY page.stamp DESC, page.id DESC, page.decisionId DESC`;
}

async function scan(projectId: string, eventId?: string, after?: EventPosition) {
  return prisma.$transaction(async (tx) => {
    const keys = candidates.parse(await tx.$queryRaw(candidateQuery(projectId, eventId, after)));
    const page = keys.slice(0, scanBudget);
    const decisions = await tx.agentEvaluation.findMany({
      where: { id: { in: page.filter((row) => row.valid).map((row) => row.decisionId) } },
      select: {
        ...evaluationHistorySelect,
        agentDefinition: { select: { id: true, name: true } },
        configurationSnapshot: true,
        event: {
          select: {
            id: true,
            observedAt: true,
            occurredAt: true,
            connectionId: true,
            payload: true,
            connection: { select: { externalId: true, provider: true } },
          },
        },
      },
    });
    const byId = new Map(decisions.map((row) => [row.id, row]));
    return {
      rows: page.map(({ valid: _valid, ...position }) => ({
        position,
        decision: byId.get(position.decisionId),
      })),
      more: keys.length > scanBudget,
    };
  });
}

export const automationEventHistoryAccessor = { scan };
