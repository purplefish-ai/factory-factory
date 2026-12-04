import { z } from 'zod';

/** Minimal launch facts for resolving a repository used by a shell tool. */
export interface ShellRepositoryContext {
  homeDirectory?: string;
  hasRepositoryContextOverride: boolean;
}

/** Local runtime facts, independent of any event/run ownership or settlement. */
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim(), 'Must be nonblank and unpadded');
export const providerSourceSchema = z.strictObject({
  version: z.literal(1),
  provider: z.enum(['CLAUDE', 'CODEX']),
  providerSessionId: id,
  runtimeIncarnationId: id,
  lifecycleGeneration: z.number().int().nonnegative(),
});
export type ProviderSource = z.infer<typeof providerSourceSchema>;
export const runtimeStopEvidenceSchema = z.strictObject({
  version: z.literal(1),
  cause: z.enum([
    'USER_STOP',
    'SHUTDOWN',
    'TIMEOUT',
    'UNEXPECTED_EXIT',
    'SYSTEM_STOP',
    'SESSION_CLOSED',
    'WORKSPACE_ARCHIVED',
  ]),
  source: providerSourceSchema.nullable(),
  status: z.enum(['LOCAL_RUNTIME_GROUP_STOPPED', 'UNKNOWN']),
  observedAt: z.iso.datetime(),
});
export type RuntimeStopEvidence = z.infer<typeof runtimeStopEvidenceSchema>;

export const sessionHookActivitySchema = z.object({
  eventName: z.string().regex(/^[A-Z][A-Za-z]{0,63}$/),
  statusMessage: z.string().trim().max(240).optional(),
  startedAtMs: z.number().int().nonnegative(),
});

export type SessionHookActivity = z.infer<typeof sessionHookActivitySchema>;

export const codexHookRunSchema = sessionHookActivitySchema.extend({
  id: z.string().min(1).max(4096),
  turnId: z.string().min(1).max(128).nullish(),
  status: z.enum(['running', 'completed', 'failed', 'blocked', 'stopped']),
  durationMs: z.number().int().nonnegative().nullish(),
});

export type CodexHookRun = z.infer<typeof codexHookRunSchema>;

export function formatHookDuration(durationMs: number): string {
  const seconds = Math.floor(Math.max(0, durationMs) / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}
