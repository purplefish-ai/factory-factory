import { z } from 'zod';
import { prisma } from '@/backend/db';
import { Prisma } from '@prisma-gen/client';
import { evaluationHistorySelect } from './agent-management-history.accessor';

const scanBudget = 200;
export const eventPositionSchema = z.strictObject({
  observedAt: z.string(),
  createdAt: z.string(),
  id: z.string(),
  decisionId: z.string(),
});
export type EventPosition = z.infer<typeof eventPositionSchema>;
const candidates = z.array(eventPositionSchema.extend({ valid: z.coerce.boolean() }));

function eventBoundary(after: EventPosition) {
  if (!after.decisionId) {
    return Prisma.sql`AND (e.observedAt,e.id) < (${after.observedAt},${after.id})`;
  }
  // A filtered scan can stop between two decisions on the same event.
  return Prisma.sql`AND (e.observedAt,e.id) <= (${after.observedAt},${after.id})
    AND (e.id != ${after.id} OR (v.createdAt,v.id) < (${after.createdAt},${after.decisionId}))`;
}

// CROSS JOIN fixes the loop order in SQLite. Walk events newest first, then
// their decisions, checking project ownership before counting a candidate.
// Neither the full project history nor a large event needs a temporary sort.
export function candidateQuery(projectId: string, eventId?: string, after?: EventPosition) {
  const decisionBoundary = after
    ? Prisma.sql`AND (v.createdAt,v.id) < (${after.createdAt},${after.decisionId})`
    : Prisma.empty;
  const boundary = eventId
    ? Prisma.sql`AND e.id = ${eventId} ${decisionBoundary}`
    : after
      ? eventBoundary(after)
      : Prisma.empty;
  return Prisma.sql`
    SELECT CAST(e.observedAt AS TEXT) AS observedAt, e.id,
      CAST(v.createdAt AS TEXT) AS createdAt, v.id AS decisionId,
      json_valid(v.configurationSnapshot, 9) AND json_valid(e.payload, 9) AS valid
    FROM AgentEvent e ${eventId ? Prisma.empty : Prisma.sql`INDEXED BY AgentEvent_observedAt_id_key`}
    CROSS JOIN AgentEvaluation v INDEXED BY AgentEvaluation_eventId_createdAt_id_idx
      ON v.eventId = e.id AND v.connectionId = e.connectionId
    CROSS JOIN AgentDefinition d ON d.id = v.agentDefinitionId
    WHERE d.projectId = ${projectId} AND e.payload IS NOT NULL ${boundary}
    ORDER BY ${eventId ? Prisma.empty : Prisma.sql`e.observedAt DESC, e.id DESC,`} v.createdAt DESC, v.id DESC
    LIMIT ${scanBudget + 1}`;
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
