import { z } from 'zod';
import { prisma } from '@/backend/db';
import { MAX_BATCH_MEMBERS } from '@/shared/agent-collection';
import {
  AgentBatchRole,
  AgentBatchStatus,
  AgentBatchCloseReason,
  AgentEvaluationStatus,
  Prisma,
} from '@prisma-gen/client';
import { evaluationHistorySelect } from './agent-management-history.accessor';

const scanBudget = 200;
export const eventPositionSchema = z.strictObject({
  observedAt: z.string(),
  createdAt: z.string(),
  id: z.string(),
  evidenceId: z.string(),
  batch: z.coerce.boolean(),
});
export type EventPosition = z.infer<typeof eventPositionSchema>;
const candidates = z.array(
  eventPositionSchema.extend({
    decisionId: z.string().nullable(),
    batchId: z.string().nullable(),
  })
);

function boundary(batch: boolean, eventId?: string, after?: EventPosition) {
  const time = batch ? Prisma.sql`m.historyObservedAt` : Prisma.sql`v.historyObservedAt`;
  const id = batch ? Prisma.sql`m.eventId` : Prisma.sql`v.eventId`;
  const event = eventId
    ? Prisma.sql`AND ${time} = (SELECT observedAt FROM AgentEvent WHERE id = ${eventId})
                 AND ${id} = ${eventId}`
    : Prisma.empty;
  if (!after) {
    return event;
  }
  if (!after.evidenceId) {
    return Prisma.sql`${event} AND (${time}, ${id}) < (${after.observedAt}, ${after.id})`;
  }
  // SQLite merges equal keys from the left (decisions) first.
  const tail = batch ? Prisma.sql`m.historyReceivedAt, m.batchId` : Prisma.sql`v.createdAt, v.id`;
  const compare = batch && !after.batch ? Prisma.sql`<=` : Prisma.sql`<`;
  return Prisma.sql`${event} AND (${time}, ${id}, ${tail})
    ${compare} (${after.observedAt}, ${after.id}, ${after.createdAt}, ${after.evidenceId})`;
}

// Recheck both indexes against actual ownership. Linked evaluations consume
// scan budget but only their membership emits. Filtering them in WHERE can
// exhaust the entire evaluation index before the merge gets its first row.
// Cast dates only after the ordered merge to keep both index seeks intact.
export function candidateQuery(projectId: string, eventId?: string, after?: EventPosition) {
  const evaluationStatuses = Prisma.join(Object.values(AgentEvaluationStatus));
  return Prisma.sql`
    SELECT CAST(observedAt AS TEXT) AS observedAt, id, CAST(createdAt AS TEXT) AS createdAt,
      evidenceId, batch, decisionId, batchId
    FROM (
      SELECT v.historyObservedAt AS observedAt, v.eventId AS id, v.createdAt, v.id AS evidenceId,
        0 AS batch,
        CASE WHEN NOT EXISTS (SELECT 1 FROM AgentBatch WHERE evaluationId = v.id)
          AND v.status IN (${evaluationStatuses})
          AND json_valid(v.configurationSnapshot, 9) AND json_valid(e.payload, 9)
          THEN v.id END AS decisionId,
        NULL AS batchId
      FROM AgentEvaluation v INDEXED BY AgentEvaluation_projectHistory_idx
      JOIN AgentDefinition d ON d.id = v.agentDefinitionId AND d.projectId = v.historyProjectId
      JOIN AgentEvent e ON e.id = v.eventId AND e.connectionId = v.connectionId
        AND e.observedAt = v.historyObservedAt
      WHERE v.historyProjectId = ${projectId} AND e.payload IS NOT NULL
        ${boundary(false, eventId, after)}
      UNION ALL
      SELECT m.historyObservedAt, m.eventId, m.historyReceivedAt, m.batchId,
        1, CASE WHEN a.status IN (${evaluationStatuses})
                AND json_valid(a.configurationSnapshot, 9) AND json_valid(opener.payload, 9)
                THEN a.id END,
        -- Prisma cannot deserialize malformed JSON or unknown enum values.
        CASE WHEN json_valid(b.policy, 9)
          AND b.status IN (${Prisma.join(Object.values(AgentBatchStatus))})
          AND (b.closeReason IS NULL OR b.closeReason IN (${Prisma.join(Object.values(AgentBatchCloseReason))}))
          AND NOT EXISTS (
            SELECT 1 FROM AgentBatchEvent member JOIN AgentEvent source ON source.id = member.eventId
            WHERE member.batchId = m.batchId AND (
              json_valid(source.payload, 9) IS NOT 1 OR member.role NOT IN (${Prisma.join(Object.values(AgentBatchRole))})
            )
          ) THEN m.batchId END
      FROM AgentBatchEvent m INDEXED BY AgentBatchEvent_projectHistory_idx
      JOIN AgentBatch b ON b.id = m.batchId AND b.connectionId = m.connectionId AND b.triggerId = m.triggerId
      JOIN AgentDefinition d ON d.id = b.agentDefinitionId AND d.projectId = m.historyProjectId
      JOIN AgentEvent e ON e.id = m.eventId AND e.connectionId = m.connectionId
        AND e.observedAt = m.historyObservedAt AND e.createdAt = m.historyReceivedAt
      LEFT JOIN AgentEvaluation a ON a.id = b.evaluationId AND a.agentDefinitionId = b.agentDefinitionId
        AND a.eventId = b.openingEventId AND a.connectionId = b.connectionId AND a.triggerId = b.triggerId
      LEFT JOIN AgentEvent opener ON opener.id = a.eventId
      WHERE m.historyProjectId = ${projectId} AND e.payload IS NOT NULL
        ${boundary(true, eventId, after)}
      ORDER BY 1 DESC, 2 DESC, 3 DESC, 4 DESC
      LIMIT ${scanBudget + 1}
    )`;
}

const agentDefinition = { select: { id: true, name: true } };
const event = {
  select: {
    id: true,
    observedAt: true,
    occurredAt: true,
    createdAt: true,
    connectionId: true,
    payload: true,
    payloadExpiresAt: true,
    connection: { select: { externalId: true, provider: true, appId: true } },
  },
};

async function scan(projectId: string, eventId?: string, after?: EventPosition) {
  return prisma.$transaction(async (tx) => {
    const keys = candidates.parse(await tx.$queryRaw(candidateQuery(projectId, eventId, after)));
    const page = keys.slice(0, scanBudget);
    const decisions = await tx.agentEvaluation.findMany({
      where: { id: { in: page.flatMap((row) => (row.decisionId ? [row.decisionId] : [])) } },
      select: {
        ...evaluationHistorySelect,
        agentDefinition,
        configurationSnapshot: true,
        event,
      },
    });
    const batches = await tx.agentBatch.findMany({
      where: { id: { in: page.flatMap((row) => (row.batchId ? [row.batchId] : [])) } },
      include: {
        agentDefinition,
        members: {
          orderBy: { position: 'asc' },
          take: MAX_BATCH_MEMBERS + 1,
          select: { event, role: true, position: true },
        },
      },
    });
    const byId = new Map(decisions.map((row) => [row.id, row]));
    const byBatch = new Map(batches.map((row) => [row.id, row]));
    return {
      rows: page.map(({ batchId, decisionId, ...position }) => ({
        position,
        decision: decisionId ? byId.get(decisionId) : undefined,
        batch: batchId ? byBatch.get(batchId) : undefined,
      })),
      more: keys.length > scanBudget,
    };
  });
}

export const automationEventHistoryAccessor = { scan };
