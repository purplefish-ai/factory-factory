import { z } from 'zod';
import { providerPlanUsageSchema } from './provider-usage';

export const NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID = 'claude-native-default';

export const claudeAccountSummarySchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['NATIVE_DEFAULT', 'MANAGED']),
  enabled: z.boolean(),
  authenticated: z.boolean(),
  email: z.string().nullable(),
  usage: providerPlanUsageSchema,
});

export type ClaudeAccountSummary = z.infer<typeof claudeAccountSummarySchema>;
