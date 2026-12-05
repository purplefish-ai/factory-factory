import { z } from 'zod';

export const diffHighlightRequestSchema = z.object({
  lines: z.array(
    z.object({
      type: z.enum(['header', 'addition', 'deletion', 'context', 'hunk']),
      content: z.string(),
      lineNumber: z.object({ old: z.number().optional(), new: z.number().optional() }).optional(),
    })
  ),
  language: z.string(),
});

export const fileHighlightRequestSchema = z.object({
  content: z.string(),
  language: z.string(),
});

export const diffHighlightResponseSchema = z
  .map(
    z.number().int().nonnegative(),
    z.array(
      z.object({
        content: z.string(),
        className: z.string().optional(),
      })
    )
  )
  .nullable();
