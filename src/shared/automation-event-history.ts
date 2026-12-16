import { z } from 'zod';
import { agentEvaluationHistorySchema } from './agent-history';
import { agentManagementIdSchema as id } from './agent-management';

const provider = z.enum(['SLACK', 'GITHUB']);
const cursor = z.string().min(1).max(8192);

export const eventListInputSchema = z.strictObject({
  projectId: id,
  provider: provider.optional(),
  connectionId: id.optional(),
  channelId: id.optional(),
  repositoryId: id.optional(),
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const eventDetailInputSchema = z.strictObject({
  projectId: id,
  eventId: id,
  cursor: cursor.optional(),
});
const eventSummarySchema = z.strictObject({
  id,
  provider,
  action: z.string().min(1).max(64),
  scopeId: id,
  occurredAt: z.iso.datetime(),
  observedAt: z.iso.datetime(),
  sourceUrl: z.url({ protocol: /^https$/, hostname: /^(slack|github)\.com$/ }).nullable(),
});
const eventDecisionSchema = z.strictObject({
  agentId: id,
  agentName: z.string(),
  evaluation: agentEvaluationHistorySchema,
});
export const eventPageSchema = z.strictObject({
  items: z.array(eventSummarySchema).max(100),
  nextCursor: cursor.nullable(),
});
export const eventDetailSchema = eventSummarySchema.extend({
  decisions: z.array(eventDecisionSchema).max(25),
  nextCursor: cursor.nullable(),
});

export type EventListInput = z.infer<typeof eventListInputSchema>;
export type EventSummary = z.infer<typeof eventSummarySchema>;
export type EventPage = z.infer<typeof eventPageSchema>;
export type EventDecision = z.infer<typeof eventDecisionSchema>;
export type EventDetail = z.infer<typeof eventDetailSchema>;
