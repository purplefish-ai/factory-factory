import { z } from 'zod';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from './claude-accounts';

export const claudeAccountMetadataSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (id) => id !== NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
      'Native default cannot be restored as a registered Claude account'
    ),
  label: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  identityKey: z.string().regex(/^[a-f0-9]{64}$/),
});

export type ClaudeAccountMetadata = z.infer<typeof claudeAccountMetadataSchema>;
