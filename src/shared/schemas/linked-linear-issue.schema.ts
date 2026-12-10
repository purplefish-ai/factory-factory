import { z } from 'zod';

export const linkedLinearIssueResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('found'),
    issue: z.object({
      id: z.string(),
      identifier: z.string(),
      title: z.string(),
      description: z.string(),
      url: z.string(),
      state: z.string(),
    }),
  }),
  z.object({
    status: z.enum([
      'workspace_not_found',
      'not_linked',
      'issue_unavailable',
      'integration_error',
      'issue_mismatch',
    ]),
  }),
]);
