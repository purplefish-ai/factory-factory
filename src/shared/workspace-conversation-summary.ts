import { z } from 'zod';

export const WorkspaceActionSchema = z.object({
  kind: z.enum(['decision', 'recovery']),
  text: z.string().trim().min(1).max(120),
});
export type WorkspaceAction = z.infer<typeof WorkspaceActionSchema>;

const ProposedActionSchema = WorkspaceActionSchema.extend({
  evidence: z.string().trim().min(1),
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
    !/[\p{L}\p{N}]/u.test(evidence) ||
    text.split(/\s+/u).length > 10 ||
    /[\r\n`]/u.test(text)
  ) {
    return null;
  }
  // Suppress offers of extra work even when the provider labeled one a decision.
  if (
    /\b(?:if (?:you(?:'d| would) like|you want|useful|helpful)|(?:do you want|would you like) (?:me to|an? |more )(?![^.!?]*\bor\b))/iu.test(
      evidence
    )
  ) {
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
