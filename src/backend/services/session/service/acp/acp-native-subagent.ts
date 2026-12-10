import { z } from 'zod';
import type { SubagentStatus } from '@/shared/acp-protocol/subagents';

export const nativeSubagentUpdateSchema = z.object({
  sessionId: z.string().min(1),
  title: z.string().nullish(),
  description: z.string().nullish(),
  capabilities: z.object({ cancel: z.record(z.string(), z.unknown()).nullish() }).nullish(),
  state: z.looseObject({ state: z.string(), stopReason: z.string().nullish() }).nullish(),
});

export type NativeSubagentUpdate = z.infer<typeof nativeSubagentUpdateSchema>;

export function isActiveChildStatus(status: SubagentStatus): boolean {
  return status === 'running' || status === 'waiting';
}

export function nativeSubagentStatus(
  snapshot: NativeSubagentUpdate['state'],
  historical: boolean
): SubagentStatus {
  if (snapshot?.state === 'running' || snapshot?.state === 'requires_action') {
    return historical ? 'unknown' : snapshot.state === 'running' ? 'running' : 'waiting';
  }
  if (snapshot?.state !== 'idle') {
    return 'unknown';
  }
  switch (snapshot.stopReason) {
    case 'end_turn':
      return 'completed';
    case 'error':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'idle';
  }
}
