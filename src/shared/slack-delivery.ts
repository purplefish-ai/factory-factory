import { z } from 'zod';

export const slackDeliveryStatusSchema = z.enum([
  'SENDING',
  'SENT',
  'RETRYABLE',
  'FAILED',
  'UNCERTAIN',
  'REVIEWED',
  'SUPPRESSED',
]);
export const slackDeliveryKindSchema = z.enum([
  'QUESTION',
  'FINDING',
  'FINAL',
  'OUTCOME',
  'FOLLOWUP_NOTICE',
]);
export const slackDeliveryLaneSchema = z.enum([
  'THREAD',
  'OUTCOME_DM',
  'QUESTION_DM',
  'FOLLOWUP_NOTICE',
]);

export const slackDeliveryReceiptSchema = z.strictObject({
  id: z.string().min(1),
  lane: slackDeliveryLaneSchema,
  kind: slackDeliveryKindSchema,
  status: slackDeliveryStatusSchema,
  permalink: z.url({ protocol: /^https$/, hostname: /^slack\.com$/ }).nullable(),
  reasonCode: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,99}$/)
    .nullable(),
});
