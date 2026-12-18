import { z } from 'zod';

export const WAKE_CHILD_WORKSPACES_DESCRIPTION =
  'Ask child workspaces to look at their mail again. Each child with unacknowledged actionable mail ' +
  'is re-armed and woken, which restarts a suspended child. Omit childWorkspaceIds to cover every ' +
  'child; children whose PRs are all merged or closed and that are not mid-turn stay asleep unless ' +
  'you name them. Only call this when the user asks for it in their current message; it starts ' +
  'agents and spends tokens. A child with no unread mail is not started.';

const wakeResultSchema = z.array(
  z.object({
    childWorkspaceId: z.string(),
    name: z.string().nullable(),
    outcome: z.enum(['woken', 'nothing_to_wake', 'skipped_finished', 'not_a_child', 'failed']),
  })
);

const OUTCOME_TEXT = {
  woken: 'woken',
  nothing_to_wake:
    'nothing to wake (no unread mail, a wake is already in flight, or the session is unavailable or waiting on a prompt review)',
  skipped_finished: 'skipped (finished; name it in childWorkspaceIds to wake it anyway)',
  not_a_child: 'not an active child of this workspace (unknown or archived)',
  failed: 'failed (see server logs)',
} as const;

export function formatWakeResults(result: unknown): string {
  const parsed = wakeResultSchema.safeParse(result);
  if (!parsed.success) {
    return 'Error: unexpected response while waking child workspaces.';
  }
  if (parsed.data.length === 0) {
    return 'No child workspaces.';
  }
  return parsed.data
    .map(
      ({ childWorkspaceId, name, outcome }) =>
        `- ${name ?? 'unknown'} (id: ${childWorkspaceId}): ${OUTCOME_TEXT[outcome]}`
    )
    .join('\n');
}
