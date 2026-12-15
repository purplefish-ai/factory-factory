import { z } from 'zod';

export const WorkspaceActionSchema = z.object({
  kind: z.enum(['decision', 'recovery']),
  text: z.string().trim().min(1).max(120),
});
export type WorkspaceAction = z.infer<typeof WorkspaceActionSchema>;

/** A finished reply's label until the summarizer describes it. */
export const PENDING_REPLY_LABEL = 'Answer ready';

export const WorkspaceSessionRequestSchema = z.object({
  dismissedAttentionKey: z.string().optional(),
  inferredAction: WorkspaceActionSchema.extend({
    kind: z.enum(['reply', 'decision', 'recovery']),
    delegatedMerge: z.boolean().optional(),
    turnId: z.string().min(1).optional(),
    sourceMessageId: z.string().min(1),
    timestamp: z.string().datetime({ offset: true }),
  })
    .nullable()
    .optional(),
  pendingTarget: z
    .object({
      requestId: z.string(),
      timestamp: z.string(),
      delivery: z.enum(['blocking', 'async']),
      preview: z.string().max(120).nullable(),
    })
    .nullish(),
});
export type WorkspaceSessionRequestFields = z.infer<typeof WorkspaceSessionRequestSchema>;

export function isSafeAttentionLabel(text: string) {
  // A display label has a wider audience than the transcript.
  if (
    /\b(?:password|passcode|private answer|secret|api[ _-]?key|access token|bearer|private key|otp)\b|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{8,}|:\/\/[^/\s]+@|[\w-]{32,}/iu.test(
      text
    )
  ) {
    return false;
  }
  return text.split(/\s+/u).length <= 10 && !/[\r\n`]/u.test(text);
}

const ProposedActionSchema = WorkspaceActionSchema.extend({
  evidence: z.string().trim().min(8),
});

/** The excerpt is transient. Only a validated kind and short label can reach a session. */
export function validateWorkspaceAction(
  candidate: unknown,
  finalReply: string
): WorkspaceAction | null {
  const parsed = ProposedActionSchema.safeParse(candidate);
  if (!parsed.success) {
    return null;
  }
  const { kind, text, evidence } = parsed.data;
  if (
    !finalReply.includes(evidence) ||
    evidence.replace(/[^\p{L}\p{N}]/gu, '').length < 4 ||
    !isSafeAttentionLabel(text)
  ) {
    return null;
  }
  // Suppress offers of extra work even when the provider labeled one a decision.
  const offer =
    /\b(?:if (?:useful|helpful|you(?:'d| would) like|you want(?! to proceed))|(?:(?:would you like me to|want me to)|(?:do you want|would you like) (?:to|an?|more))\b(?![^.!?]*\bor\b))/iu;
  if (offer.test(evidence) || offer.test(text)) {
    return null;
  }
  return { kind, text };
}

export const WorkspaceMetadataResultSchema = z.object({
  // Constrain the provider's output shape here. Validate the display limits
  // independently so a bad suggestion cannot discard a useful summary.
  action: z
    .object({ kind: WorkspaceActionSchema.shape.kind, text: z.string(), evidence: z.string() })
    .nullable()
    .optional(),
  title: z.string().trim().min(1).max(100),
  branch: z
    .string()
    .min(1)
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  summary: z.string().trim().min(1).max(500),
  sidebarSummary: z.string().trim().min(1).max(120),
});
export type WorkspaceMetadataResult = z.infer<typeof WorkspaceMetadataResultSchema>;

export const WorkspaceConversationSummarySchema = WorkspaceMetadataResultSchema.omit({
  action: true,
}).extend({
  generatedAt: z.string().datetime(),
  sourceSessionId: z.string(),
  sourceMessageId: z.string(),
});
export type WorkspaceConversationSummary = z.infer<typeof WorkspaceConversationSummarySchema>;
