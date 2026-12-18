import { z } from 'zod';

/** Opaque, live-runtime capability; persisted/display identity never grants control. */
export const sessionStopControlSchema = z.object({
  controlId: z.string().min(1),
  runtimeId: z.string().min(1),
});
export type SessionStopControl = z.infer<typeof sessionStopControlSchema>;

export const sessionStopTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), id: z.string().min(1), controlId: z.string().min(1) }),
  z.object({
    kind: z.literal('subagent'),
    id: z.string().min(1),
    controlId: z.string().min(1),
  }),
]);
export const sessionStopTargetParamsSchema = z.object({
  sessionId: z.string().min(1),
  target: sessionStopTargetSchema,
});
export type SessionStopTarget = z.infer<typeof sessionStopTargetSchema>;

export interface AcpBackgroundTask {
  id: string;
  name: string;
  kind: 'shell' | 'turn' | 'task';
  stopControl?: SessionStopControl;
}

export interface AcpBackgroundWork {
  backgroundTasks: AcpBackgroundTask[];
  runningSubagents: number;
  activeGoals: number;
}

export function hasAgentBackgroundWork(work: AcpBackgroundWork): boolean {
  return (
    work.activeGoals > 0 ||
    work.runningSubagents > 0 ||
    work.backgroundTasks.some((task) => task.kind !== 'shell')
  );
}

/** Codex ACP uses a generation suffix when an existing child thread resumes. */
export function getSubagentThreadId(sessionId: string): string {
  return sessionId.replace(/:generation:[1-9]\d*$/, '');
}

export const SUBAGENTS_CAPABILITY_META_KEY = 'factoryfactory.ai/subagents';
export const SUBAGENT_TOOL_META_KEY = 'factoryfactory.ai/subagent';
export const SUBAGENTS_LIST_METHOD = 'factoryfactory.ai/subagents/list';
export const SUBAGENTS_READ_METHOD = 'factoryfactory.ai/subagents/read';
export const SUBAGENTS_CHANGED_METHOD = 'factoryfactory.ai/subagents/changed';

export const subagentToolMetadataSchema = z
  .object({
    id: z.string().min(1),
    parentSessionId: z.string().min(1),
  })
  .passthrough();

const metaSchema = z.record(z.string(), z.unknown()).nullable().optional();

const annotationsSchema = z
  .object({
    _meta: metaSchema,
    audience: z
      .array(z.enum(['assistant', 'user']))
      .nullable()
      .optional(),
    lastModified: z.string().nullable().optional(),
    priority: z.number().nullable().optional(),
  })
  .passthrough();

const textResourceContentsSchema = z
  .object({
    _meta: metaSchema,
    mimeType: z.string().nullable().optional(),
    text: z.string(),
    uri: z.string(),
  })
  .passthrough();

const blobResourceContentsSchema = z
  .object({
    _meta: metaSchema,
    blob: z.string(),
    mimeType: z.string().nullable().optional(),
    uri: z.string(),
  })
  .passthrough();

const contentBlockSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      _meta: metaSchema,
      annotations: annotationsSchema.nullable().optional(),
      text: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('image'),
      _meta: metaSchema,
      annotations: annotationsSchema.nullable().optional(),
      data: z.string(),
      mimeType: z.string(),
      uri: z.string().nullable().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('audio'),
      _meta: metaSchema,
      annotations: annotationsSchema.nullable().optional(),
      data: z.string(),
      mimeType: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('resource_link'),
      _meta: metaSchema,
      annotations: annotationsSchema.nullable().optional(),
      description: z.string().nullable().optional(),
      mimeType: z.string().nullable().optional(),
      name: z.string(),
      size: z.number().nullable().optional(),
      title: z.string().nullable().optional(),
      uri: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('resource'),
      _meta: metaSchema,
      annotations: annotationsSchema.nullable().optional(),
      resource: z.union([textResourceContentsSchema, blobResourceContentsSchema]),
    })
    .passthrough(),
]);

const toolKindSchema = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
]);

const toolCallStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed']);

const toolCallLocationSchema = z
  .object({
    _meta: metaSchema,
    line: z.number().int().nonnegative().nullable().optional(),
    path: z.string(),
  })
  .passthrough();

const toolCallContentSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('content'),
      _meta: metaSchema,
      content: contentBlockSchema,
    })
    .passthrough(),
  z
    .object({
      type: z.literal('diff'),
      _meta: metaSchema,
      newText: z.string(),
      oldText: z.string().nullable().optional(),
      path: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('terminal'),
      _meta: metaSchema,
      terminalId: z.string(),
    })
    .passthrough(),
]);

const contentChunkFields = {
  _meta: metaSchema,
  content: contentBlockSchema,
  messageId: z.string().nullable().optional(),
};

const planEntrySchema = z
  .object({
    _meta: metaSchema,
    content: z.string(),
    priority: z.enum(['high', 'medium', 'low']),
    status: z.enum(['pending', 'in_progress', 'completed']),
  })
  .passthrough();

export const subagentTranscriptUpdateSchema = z.discriminatedUnion('sessionUpdate', [
  z
    .object({
      sessionUpdate: z.literal('session_message'),
      messageId: z.string().min(1),
      senderSessionId: z.string().nullish(),
      recipientSessionId: z.string().nullish(),
      senderMessageId: z.string().nullish(),
      recipientMessageId: z.string().nullish(),
      content: z.array(contentBlockSchema).nullish(),
      _meta: metaSchema,
    })
    .passthrough(),
  z
    .object({
      sessionUpdate: z.literal('session_message_chunk'),
      messageId: z.string().min(1),
      content: contentBlockSchema,
      _meta: metaSchema,
    })
    .passthrough(),
  z.object({ sessionUpdate: z.literal('user_message_chunk'), ...contentChunkFields }).passthrough(),
  z
    .object({ sessionUpdate: z.literal('agent_message_chunk'), ...contentChunkFields })
    .passthrough(),
  z
    .object({ sessionUpdate: z.literal('agent_thought_chunk'), ...contentChunkFields })
    .passthrough(),
  z
    .object({
      sessionUpdate: z.literal('tool_call'),
      _meta: metaSchema,
      content: z.array(toolCallContentSchema).optional(),
      kind: toolKindSchema.optional(),
      locations: z.array(toolCallLocationSchema).optional(),
      rawInput: z.unknown().optional(),
      rawOutput: z.unknown().optional(),
      status: toolCallStatusSchema.optional(),
      title: z.string().min(1),
      toolCallId: z.string().min(1),
    })
    .passthrough(),
  z
    .object({
      sessionUpdate: z.literal('tool_call_update'),
      _meta: metaSchema,
      content: z.array(toolCallContentSchema).nullable().optional(),
      kind: toolKindSchema.nullable().optional(),
      locations: z.array(toolCallLocationSchema).nullable().optional(),
      rawInput: z.unknown().optional(),
      rawOutput: z.unknown().optional(),
      status: toolCallStatusSchema.nullable().optional(),
      title: z.string().nullable().optional(),
      toolCallId: z.string().min(1),
    })
    .passthrough(),
  z
    .object({
      sessionUpdate: z.literal('plan'),
      _meta: metaSchema,
      entries: z.array(planEntrySchema),
    })
    .passthrough(),
]);

export const subagentBrowseCapabilitySchema = z
  .object({
    version: z.literal(1),
    list: z.literal(true),
    read: z.literal(true),
    notifications: z.literal(true),
  })
  .passthrough();

export const subagentStatusSchema = z.enum([
  'starting',
  'running',
  'waiting',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'idle',
  'unknown',
]);

export const subagentSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().nullable(),
    model: z.string().trim().min(1).optional(),
    status: subagentStatusSchema,
    stopControl: sessionStopControlSchema.optional(),
    generation: z.number().int().positive().optional(),
    nativeLifecycle: z.literal(true).optional(),
    createdAt: z.string().datetime({ offset: true }).nullable(),
    updatedAt: z.string().datetime({ offset: true }).nullable(),
    completedAt: z.string().datetime({ offset: true }).nullable(),
    latestActivity: z.string().nullable(),
    resultPreview: z.string().nullable(),
  })
  .passthrough();

const cursorSchema = z.string().min(1).nullish();
const nextCursorSchema = z.string().min(1).nullable();

export const subagentListParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    cursor: cursorSchema,
    limit: z.number().int().min(1).max(100).default(50),
  })
  .passthrough();

export const subagentListResultSchema = z
  .object({
    subagents: z.array(subagentSummarySchema),
    nextCursor: nextCursorSchema,
  })
  .passthrough();

export const subagentReadParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    subagentId: z.string().min(1),
    cursor: cursorSchema,
    limit: z.number().int().min(1).max(100).default(10),
  })
  .passthrough();

export const subagentReadResultSchema = z
  .object({
    projectionBoundary: z.literal('turn'),
    // Factory Factory native sessions only. Identifies all turns before the active turn.
    historyRevision: z.string().min(1).optional(),
    updates: z.array(subagentTranscriptUpdateSchema),
    nextCursor: nextCursorSchema,
  })
  .passthrough();

export const subagentsChangedParamsSchema = z
  .object({
    sessionId: z.string().min(1),
    subagentId: z.string().min(1),
    change: z.enum(['created', 'updated', 'completed']),
  })
  .passthrough();

export type SubagentBrowseCapability = z.infer<typeof subagentBrowseCapabilitySchema>;
export type SubagentToolMetadata = z.infer<typeof subagentToolMetadataSchema>;
export type SubagentStatus = z.infer<typeof subagentStatusSchema>;
export type SubagentSummary = z.infer<typeof subagentSummarySchema>;
export type SubagentTranscriptUpdate = z.infer<typeof subagentTranscriptUpdateSchema>;
export type SubagentListParams = z.infer<typeof subagentListParamsSchema>;
export type SubagentListResult = z.infer<typeof subagentListResultSchema>;
export type SubagentReadParams = z.infer<typeof subagentReadParamsSchema>;
export type SubagentReadResult = z.infer<typeof subagentReadResultSchema>;
export type SubagentsChangedParams = z.infer<typeof subagentsChangedParamsSchema>;
