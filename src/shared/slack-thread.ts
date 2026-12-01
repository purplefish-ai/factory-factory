import { z } from 'zod';
import { slackDeliveryReceiptSchema, slackDeliveryStatusSchema } from './slack-delivery';

export const slackThreadMcpGrantEnv = 'FF_SLACK_THREAD_MCP_GRANT';
export const slackThreadMcpReplyEnv = 'FF_SLACK_THREAD_MCP_REPLY';

const timestamp = z.string().regex(/^\d{1,20}\.\d{1,20}$/);

export const slackThreadReadInputSchema = z.strictObject({
  after: timestamp.optional(),
  limit: z.number().int().min(1).max(50).default(25),
});

export const slackThreadReadResultSchema = z.union([
  z.strictObject({
    status: z.literal('OK'),
    messages: z
      .array(
        z.strictObject({
          ts: timestamp,
          authorId: z.string().nullable(),
          text: z.string(),
          permalink: z.url(),
        })
      )
      .max(50),
    nextAfter: timestamp.nullable(),
    hasMore: z.boolean(),
  }),
  z.strictObject({
    status: z.enum(['UNAVAILABLE', 'RATE_LIMITED', 'MISSING_SCOPE']),
    retryAfterMs: z.number().int().positive().optional(),
  }),
]);

export const slackThreadReplyInputSchema = z.strictObject({
  message: z.string().trim().min(1).max(3000),
  kind: z.enum(['QUESTION', 'FINDING', 'FINAL']),
  replyKey: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,128}$/),
});

export const slackThreadReplyResultSchema = z.strictObject({
  status: slackDeliveryStatusSchema,
  permalink: slackDeliveryReceiptSchema.shape.permalink,
  slackMessageTs: timestamp.nullable(),
  reasonCode: z.string().nullable(),
});

export type SlackThreadReadInput = z.output<typeof slackThreadReadInputSchema>;
export type SlackThreadReadResult = z.output<typeof slackThreadReadResultSchema>;
export type SlackThreadReplyInput = z.output<typeof slackThreadReplyInputSchema>;
export type SlackThreadReplyResult = z.output<typeof slackThreadReplyResultSchema>;
