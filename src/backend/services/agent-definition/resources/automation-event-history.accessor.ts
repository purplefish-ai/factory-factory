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
    return Prisma.sql`AND (v.historyObservedAt, v.eventId) < (${after.observedAt}, ${after.id})`;
  }
  // A filtered scan can stop between two decisions on the same event.
  return Prisma.sql`AND (v.historyObservedAt, v.eventId, v.createdAt, v.id)
    < (${after.observedAt}, ${after.id}, ${after.createdAt}, ${after.decisionId})`;
}

// The index scopes both the seek and the sort. Its derived keys are never
// evidence of ownership: recheck them against the original rows before LIMIT.
export function candidateQuery(projectId: string, eventId?: string, after?: EventPosition) {
  const event = eventId
    ? Prisma.sql`AND v.historyObservedAt = (SELECT observedAt FROM AgentEvent WHERE id = ${eventId})
                 AND v.eventId = ${eventId}`
    : Prisma.empty;
  return Prisma.sql`
    SELECT CAST(e.observedAt AS TEXT) AS observedAt, e.id,
      CAST(v.createdAt AS TEXT) AS createdAt, v.id AS decisionId,
      json_valid(v.configurationSnapshot, 9) AND json_valid(e.payload, 9) AS valid
    FROM AgentEvaluation v INDEXED BY AgentEvaluation_projectHistory_idx
    JOIN AgentDefinition d ON d.id = v.agentDefinitionId AND d.projectId = v.historyProjectId
    JOIN AgentEvent e ON e.id = v.eventId AND e.connectionId = v.connectionId
      AND e.observedAt = v.historyObservedAt
    WHERE v.historyProjectId = ${projectId} AND e.payload IS NOT NULL ${event}
      ${after ? eventBoundary(after) : Prisma.empty}
    ORDER BY v.historyObservedAt DESC, v.eventId DESC, v.createdAt DESC, v.id DESC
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
            connection: { select: { externalId: true, provider: true, appId: true } },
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
