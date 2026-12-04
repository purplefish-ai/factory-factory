import { z } from 'zod';
import {
  agentCapabilitySchema,
  agentManagementIdSchema,
  agentNativeIntentSchema,
  savedAgentSpecificationSchema,
} from './agent-management';
import { slackEmojiNameSchema, slackReactionPromptSchema } from './schemas/agent-definition.schema';
import { slackConnectionSummarySchema } from './slack-connection';

export const createSlackReactionAutomationSchema = z.strictObject({
  projectId: agentManagementIdSchema,
  connectionId: agentManagementIdSchema,
  channelId: z.string().trim().min(1).max(256),
  emoji: z
    .string()
    .trim()
    .transform((value) => value.replace(/^:(.*):$/, '$1'))
    .pipe(slackEmojiNameSchema),
  prompt: slackReactionPromptSchema,
});

export const agentNativeValidationSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('VALIDATED'), intent: agentNativeIntentSchema }),
  z.strictObject({
    status: z.enum(['UNSUPPORTED', 'UNAVAILABLE']),
    reasonCode: z.enum(['UNSUPPORTED_REASONING_EFFORT', 'NATIVE_DISCOVERY_UNAVAILABLE']),
    explanation: z.string().max(500),
  }),
]);
export const agentDraftValidationInputSchema = z.strictObject({
  projectId: agentManagementIdSchema,
  specification: savedAgentSpecificationSchema,
});
export const agentDraftValidationSchema = z.strictObject({
  triggers: z
    .array(
      z.strictObject({
        index: z.number().int().nonnegative(),
        triggerId: agentManagementIdSchema.nullable(),
        capability: agentCapabilitySchema,
      })
    )
    .max(20),
  execution: agentNativeValidationSchema,
});
export const agentProjectSourcesInputSchema = z.strictObject({
  projectId: agentManagementIdSchema,
  connectionId: agentManagementIdSchema.optional(),
  cursor: z.string().max(1000).optional(),
});
export const agentProjectSourcesSchema = z.strictObject({
  project: z.strictObject({ id: agentManagementIdSchema, name: z.string() }),
  slack: z.strictObject({
    connections: z.array(slackConnectionSummarySchema),
    channels: z.array(z.strictObject({ id: z.string(), name: z.string() })).optional(),
    nextCursor: z.string().nullable().optional(),
  }),
  github: z.union([
    z.strictObject({
      connectionId: agentManagementIdSchema,
      repository: z.strictObject({ id: z.string(), name: z.string(), labels: z.array(z.string()) }),
    }),
    z.strictObject({ error: z.string().max(500) }),
  ]),
});
