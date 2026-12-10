import { z } from 'zod';
import { githubRepoNumberSchema } from './github-repo-number';

const workspaceIdSchema = z.string().min(1).max(256);
const evidenceIdSchema = z.hash('sha256');
const scopeSchema = z.strictObject({
  workspaceIds: z.array(workspaceIdSchema).min(1).max(20),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  candidateLimit: z.number().int().min(1).max(100),
});
const selectionSchema = z.strictObject({
  evidenceId: evidenceIdSchema,
  workspaceId: workspaceIdSchema,
  ...githubRepoNumberSchema.shape,
});

function validWindow({ from, to }: z.infer<typeof scopeSchema>) {
  const difference = Date.parse(to) - Date.parse(from);
  return difference > 0 && difference <= 7 * 24 * 60 * 60 * 1000;
}

export const workspacePrRecoveryPreviewInputSchema = scopeSchema.refine(validWindow, {
  message: 'Select an increasing time range of at most seven days.',
});
export const workspacePrRecoveryApplyInputSchema = scopeSchema
  .extend({ selected: z.array(selectionSchema).min(1).max(50) })
  .refine(validWindow, { message: 'Select an increasing time range of at most seven days.' })
  .refine(
    ({ workspaceIds, selected, candidateLimit }) =>
      selected.length <= candidateLimit &&
      selected.every((row) => workspaceIds.includes(row.workspaceId)),
    { message: 'Selected candidates must be within the preview scope.' }
  )
  .refine(
    ({ selected }) =>
      new Set(selected.map(({ evidenceId }) => evidenceId.toLowerCase())).size === selected.length,
    { message: 'Select each candidate only once.', path: ['selected'] }
  );

export const workspacePrRecoveryPreviewResultSchema = z.object({
  truncated: z.boolean(),
  workspaces: z.array(
    z.object({
      id: workspaceIdSchema,
      historyComplete: z.boolean(),
      eligible: z.boolean(),
    })
  ),
  candidates: z.array(
    selectionSchema.extend({
      url: z.url(),
      at: z.iso.datetime(),
      source: z.enum(['claude_session', 'native_claude_subagent']),
      evidence: z.enum(['paired_creation', 'exact_head_lookup', 'provider_reference']),
      status: z.enum([
        'already_linked',
        'detached',
        'eligible',
        'ambiguous',
        'workspace_unavailable',
      ]),
    })
  ),
});

export const workspacePrRecoveryApplyResultSchema = z.array(
  z.intersection(
    selectionSchema,
    z.discriminatedUnion('outcome', [
      z.object({
        outcome: z.enum(['attached', 'already_linked']),
        prId: z.string(),
        syncStatus: z.enum(['pending', 'synced']),
      }),
      z.object({ outcome: z.literal('detached'), prId: z.string() }),
      z.object({ outcome: z.enum(['workspace_unavailable', 'evidence_unavailable', 'failed']) }),
    ])
  )
);
