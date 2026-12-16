import { z } from 'zod';
import { agentSourceScanSchema } from './agent-source-state';
import {
  AgentActivationState,
  AgentDeliveryState,
  AgentEvaluationStatus,
  AgentLaunchPhase,
  SessionProvider,
} from './core/enums';
import {
  agentActivationGenerationSchema,
  agentDefinitionRevisionSchema,
  agentTriggerRevisionSchema,
  agentDefinitionInputSchema,
  agentExecutionConfigSchema,
  agentRunInputSchema,
  agentTriggerInputSchema,
  slackEmojiNameSchema,
  slackProviderTimestampSchema,
} from './schemas/agent-definition.schema';

const id = z.string().trim().min(1).max(256);
const revision = agentDefinitionRevisionSchema;
const generation = agentActivationGenerationSchema;
const timestamp = z.iso.datetime();
const providerTimestamp = slackProviderTimestampSchema;
const reasonCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,99}$/);
export const agentSourceOrderSchema = revision;
export const agentActivationStateSchema = z.enum(AgentActivationState);
export const agentLaunchPhaseSchema = z.enum(AgentLaunchPhase);
export const agentDeliveryStateSchema = z.enum(AgentDeliveryState);
export const agentEvaluationStatusSchema = z.enum(AgentEvaluationStatus);

const eventFields = {
  version: z.literal(1),
  occurredAt: timestamp,
  observedAt: timestamp,
  sourceUrl: z.url().max(2048),
};
/**
 * GitHub reports a deleted account as a null user, so a GitHub actor or issue author can be
 * unknown. Nothing matches on these identities: actor filters are rejected everywhere.
 */
const githubAccountId = id.nullable();
/** GitHub issue-event actions that can start a run; every other feed row is an ordering anchor. */
export const agentGithubExecutableActions = ['labeled', 'reopened'] as const;
export function isAgentGithubExecutableAction(action: string) {
  return agentGithubExecutableActions.some((supported) => supported === action);
}
const slackEventFields = {
  ...eventFields,
  provider: z.literal('SLACK'),
  actorId: id,
  workspaceId: id,
  appId: id,
  channelId: id,
};

export const agentEventPayloadSchema = z.discriminatedUnion('provider', [
  z.strictObject({
    ...eventFields,
    provider: z.literal('GITHUB'),
    repositoryId: id,
    repositoryFullName: id,
    action: z.string().min(1).max(64),
    actorId: githubAccountId,
    creatorId: githubAccountId,
    issue: z.strictObject({
      number: z.number().int().positive(),
      title: z.string().max(4096),
      body: z.string().max(100_000),
      addedLabel: z.string().max(256).nullable(),
      // The issue's labels when the event was captured; payloads stored earlier have none.
      labels: z.array(z.string().min(1).max(256)).max(100).default([]),
    }),
  }),
  z.discriminatedUnion('action', [
    z.strictObject({
      ...slackEventFields,
      action: z.literal('message'),
      eventTs: providerTimestamp,
      threadTs: providerTimestamp.nullable(),
      actorType: z.enum(['HUMAN', 'BOT', 'SYSTEM']),
      subtype: z.string().max(100).nullable(),
      text: z.string().max(100_000),
    }),
    z.strictObject({
      ...slackEventFields,
      action: z.literal('reaction_added'),
      emoji: slackEmojiNameSchema,
      reactionTs: providerTimestamp,
      messageTs: providerTimestamp,
      messageAuthorId: id.optional(),
    }),
  ]),
]);
export const agentEventInputSchema = z.strictObject({
  connectionId: id,
  providerEventId: id,
  payload: agentEventPayloadSchema,
});
export const agentEventOrderInputSchema = z.strictObject({
  connectionId: id,
  eventIds: z
    .array(id)
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length, 'Event identities must be unique'),
});

export const agentActivationBoundarySchema = z.discriminatedUnion('provider', [
  // A null head is an empty feed. Its ordinal is the source epoch's starting high water:
  // zero before any reset, the retained lastSourceOrder after one. Only the source's
  // per-epoch proof knows that value, so it is checked when the baseline resolves.
  z.strictObject({
    provider: z.literal('GITHUB'),
    headEventId: id.nullable(),
    sourceOrder: generation,
  }),
  z.strictObject({
    provider: z.literal('SLACK'),
    workspaceId: id,
    appId: id,
    channels: z
      .array(z.strictObject({ channelId: id, eventTs: providerTimestamp }))
      .min(1)
      .max(100)
      .refine(
        (channels) =>
          new Set(channels.map((channel) => channel.channelId)).size === channels.length,
        'Channel boundaries must be unique'
      ),
  }),
]);
const pendingActivationFields = {
  version: z.literal(1),
  activationGeneration: revision,
  definitionRevision: revision,
  triggerRevision: agentTriggerRevisionSchema,
  connectionId: id,
  expiresAt: timestamp,
};
/** A GitHub STARTING generation waits for its prepared baseline to resolve. */
export const agentGithubPendingActivationSchema = z.strictObject({
  ...pendingActivationFields,
  provider: z.literal('GITHUB'),
  baselineId: id.nullable(),
});
/** The code in a Slack verification message: twelve characters without look-alikes. */
export const agentSlackVerificationCodeSchema = z
  .string()
  .regex(/^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/);
/**
 * A Slack STARTING generation waits for a verification message in each
 * selected channel. The expected workspace and app are stored before the
 * listener opens; each channel's `eventTs` is the provider timestamp of the
 * message that verified it, and becomes that channel's activation boundary.
 */
export const agentSlackPendingActivationSchema = z.strictObject({
  ...pendingActivationFields,
  provider: z.literal('SLACK'),
  workspaceId: id,
  appId: id,
  nonce: agentSlackVerificationCodeSchema,
  // Grouped messages only. The last examined receipt for this generation.
  receiptCursor: z.number().int().nonnegative().optional(),
  reaction: z
    .strictObject({
      emoji: slackEmojiNameSchema,
      startedAt: timestamp,
      reactorIds: z.array(id).min(1).max(100).optional(),
    })
    .optional(),
  channels: z
    .array(
      z.strictObject({
        channelId: id,
        name: z.string().max(500).nullable(),
        eventTs: providerTimestamp.nullable(),
      })
    )
    .min(1)
    .max(100)
    .refine(
      (channels) => new Set(channels.map((channel) => channel.channelId)).size === channels.length,
      'Pending channels must be unique'
    ),
});
export const agentPendingActivationSchema = z.discriminatedUnion('provider', [
  agentGithubPendingActivationSchema,
  agentSlackPendingActivationSchema,
]);
export const agentSourceCursorSchema = z.discriminatedUnion('provider', [
  z.strictObject({
    version: z.literal(1),
    provider: z.literal('GITHUB'),
    committedHeadEventId: id.nullable(),
    scan: agentSourceScanSchema.nullable(),
  }),
  z.strictObject({
    version: z.literal(1),
    provider: z.literal('SLACK'),
    gaps: z.array(z.strictObject({ from: timestamp, to: timestamp.nullable() })).max(100),
  }),
]);
export const agentSourceHealthSchema = z.strictObject({
  state: z.enum(['READY', 'STARTING', 'CATCHING_UP', 'DISCONNECTED', 'ERROR', 'RECOVERY_REQUIRED']),
  reasonCode: reasonCode.nullable(),
  updatedAt: timestamp,
});
export const agentResolvedExecutionConfigSchema = agentExecutionConfigSchema.safeExtend({
  provider: z.enum(SessionProvider),
  model: id,
});
export const agentClassifierIdentitySchema = z.strictObject({
  provider: z.enum(SessionProvider),
  model: id,
  promptVersion: id,
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const agentEvaluationSnapshotSchema = z.strictObject({
  definition: agentDefinitionInputSchema,
  trigger: agentTriggerInputSchema,
  executionConfig: agentResolvedExecutionConfigSchema,
  input: agentRunInputSchema,
});

// Invalid/unresolved configuration is retained as data only, never usable for admission.
export const agentEvaluationFailureSnapshotSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('NON_DISPATCHING'),
  definition: z.strictObject({
    name: z.string(),
    instructions: z.string(),
    isEnabled: z.boolean(),
    executionConfig: z.json(),
  }),
  trigger: z.json(),
  input: agentRunInputSchema,
});

export const agentEvaluationInputSchema = z
  .strictObject({
    eventId: id,
    agentDefinitionId: id,
    triggerId: id,
    definitionRevision: revision,
    triggerRevision: agentTriggerRevisionSchema,
    activationGeneration: generation,
    status: agentEvaluationStatusSchema,
    reasonCode,
    explanation: z.string().max(2000),
    executionConfig: agentExecutionConfigSchema,
    input: agentRunInputSchema,
    classifier: agentClassifierIdentitySchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (
      input.status === 'MATCHED' &&
      !agentResolvedExecutionConfigSchema.safeParse(input.executionConfig).success
    ) {
      ctx.addIssue({ code: 'custom', message: 'Matches require resolved execution settings' });
    }
  });
export const agentAdmissionInputSchema = z.strictObject({
  evaluationId: id,
  batch: z.strictObject({ id, leaseGeneration: revision }).optional(),
  definitionRevision: revision,
  triggerRevision: agentTriggerRevisionSchema,
  activationGeneration: generation,
});
export const agentRuntimeReasonSchema = z.enum([
  'NOT_FOUND',
  'OWNERSHIP_MISMATCH',
  'STALE_REVISION',
  'STALE_EVENT_COHORT',
  'ACTIVATION_STARTING',
  'SOURCE_ORDER_PENDING',
  'BEFORE_ACTIVATION',
  'SOURCE_IDENTITY_MISMATCH',
  'DEFINITION_DISABLED',
  'EXECUTION_NOT_VALIDATED',
  'TRIGGER_DISABLED',
  'CONNECTION_UNAVAILABLE',
  'SOURCE_RECOVERY_REQUIRED',
  'UNSUPPORTED_TRIGGER',
  'PROJECT_ARCHIVED',
  'EVENT_EXPIRED',
  'INVALID_STORED_DATA',
  'VERIFICATION_MESSAGE',
  'NOT_MATCHED',
  'BATCH_REQUIRED',
  'EARLIER_EVALUATION_PENDING',
  'EARLIER_EVALUATION_ERROR',
  'QUEUE_OVERFLOW',
  'QUEUE_EXPIRED',
  'CAPACITY',
  'WAITING',
  'EMPTY',
]);
const rejection = { reason: agentRuntimeReasonSchema };
export const agentEvaluationResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('RECORDED'), evaluationId: id }),
  z.strictObject({ status: z.literal('DUPLICATE'), evaluationId: id }),
  z.strictObject({ status: z.literal('DEFERRED'), ...rejection }),
  z.strictObject({ status: z.literal('REJECTED'), ...rejection }),
]);
export const agentAdmissionResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ADMITTED'), runId: id }),
  z.strictObject({ status: z.literal('COALESCED'), runId: id }),
  z.strictObject({ status: z.literal('DEFERRED'), ...rejection }),
  z.strictObject({ status: z.literal('REJECTED'), ...rejection }),
]);
export const agentClaimResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('CLAIMED'),
    runId: id,
    workerGeneration: revision,
    attemptGeneration: revision,
    reservedWorkspaceId: id,
    reservedSessionId: id,
    initialMessageId: id,
  }),
  z.strictObject({ status: z.literal('DEFERRED'), ...rejection }),
]);
export const agentRunResultSchema = z.strictObject({
  version: z.literal(1),
  summary: z.string().max(2000),
  pullRequests: z
    .array(z.strictObject({ url: z.url().max(2048), number: z.number().int().positive() }))
    .max(20),
});
export const agentInitialDeliverySchema = z.strictObject({
  runId: id,
  state: agentDeliveryStateSchema,
  attemptGeneration: revision,
  sendAttemptId: id,
  messageId: id,
  providerTurnId: id.nullable(),
  sendingAt: timestamp.nullable(),
  acceptedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
});

export type AgentEventInput = z.input<typeof agentEventInputSchema>;
export type AgentEventOrderInput = z.input<typeof agentEventOrderInputSchema>;
export type AgentEvaluationInput = z.input<typeof agentEvaluationInputSchema>;
export type AgentAdmissionInput = z.input<typeof agentAdmissionInputSchema>;
export type AgentEvaluationResult = z.infer<typeof agentEvaluationResultSchema>;
export type AdmissionResult = z.infer<typeof agentAdmissionResultSchema>;
export type AgentClaimResult = z.infer<typeof agentClaimResultSchema>;
export type AgentRuntimeReason = z.infer<typeof agentRuntimeReasonSchema>;
export type AgentEventPayload = z.infer<typeof agentEventPayloadSchema>;

export type AgentActivationBoundary = z.infer<typeof agentActivationBoundarySchema>;
export type AgentGithubPendingActivation = z.infer<typeof agentGithubPendingActivationSchema>;
export type AgentSlackPendingActivation = z.infer<typeof agentSlackPendingActivationSchema>;

export type AgentExecutionConfig = z.infer<typeof agentExecutionConfigSchema>;
export type AgentResolvedExecutionConfig = z.infer<typeof agentResolvedExecutionConfigSchema>;
