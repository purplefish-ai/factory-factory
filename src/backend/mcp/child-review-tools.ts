import { z } from 'zod';

export const LIST_CHILD_WORKSPACES_DESCRIPTION =
  "List this workspace's child workspaces with their attached pull requests (PR ids, numbers, states and URLs). " +
  'Use it to pick children or PRs for run_child_adversarial_reviews.';

export const RUN_CHILD_REVIEWS_DESCRIPTION =
  'Queue an adversarial review (a read-only review by the Admin-configured reviewer model; ' +
  'it is posted to the PR when Admin settings allow) of open pull requests on child workspaces. Omit both arguments to cover ' +
  'every child; pass childWorkspaceIds or prIds to target. Only call this when the user asks ' +
  'for it in their current message; never in response to completion mail or to re-check fixes. ' +
  'Returns at once with one line per PR; outcomes arrive later as mail.';

const childListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    projectName: z.string(),
    kanbanColumn: z.string().nullish(),
    prs: z.array(
      z.object({
        id: z.string(),
        url: z.string(),
        number: z.number().nullable(),
        state: z.string(),
      })
    ),
  })
);

export function formatChildList(result: unknown): string {
  const parsed = childListSchema.safeParse(result);
  if (!parsed.success) {
    return 'Error: unexpected response while listing child workspaces.';
  }
  if (parsed.data.length === 0) {
    return 'No child workspaces.';
  }
  return parsed.data
    .map((child) => {
      const head = `${child.name} (id: ${child.id}, project: ${child.projectName}${child.kanbanColumn ? `, board: ${child.kanbanColumn}` : ''})`;
      const prs =
        child.prs.length === 0
          ? ['  - no pull requests']
          : child.prs.map(
              (pr) =>
                `  - ${pr.number === null ? '' : `#${pr.number} `}${pr.state.toLowerCase()} (prId: ${pr.id}) ${pr.url}`
            );
      return [head, ...prs].join('\n');
    })
    .join('\n');
}

const reviewBatchSchema = z.object({
  rows: z.array(
    z.object({
      childWorkspaceId: z.string(),
      childName: z.string(),
      prId: z.string().nullable(),
      prNumber: z.number().nullable(),
      prUrl: z.string().nullable(),
      status: z.enum(['queued', 'already_active', 'skipped']),
      reason: z.string().optional(),
      queuePosition: z.number().optional(),
    })
  ),
});

export function formatReviewBatch(result: unknown): string {
  const parsed = reviewBatchSchema.safeParse(result);
  if (!parsed.success) {
    return 'Error: unexpected response while queueing reviews.';
  }
  const { rows } = parsed.data;
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  const queued = count('queued');
  if (queued === 0 && rows.length === 0) {
    return 'No child workspaces to review.';
  }
  const startingNow = rows.filter(
    (row) => row.status === 'queued' && row.queuePosition === 0
  ).length;
  const lines = [
    `Queued ${queued} PR review${queued === 1 ? '' : 's'} (${startingNow} starting now), ${count('already_active')} already queued or running, ${count('skipped')} skipped.`,
    queued > 0
      ? 'Results arrive later as mail from the children; do not poll or start another review unless the user asks.'
      : '',
  ].filter(Boolean);
  const byChild = new Map<string, typeof rows>();
  for (const row of rows) {
    byChild.set(row.childWorkspaceId, [...(byChild.get(row.childWorkspaceId) ?? []), row]);
  }
  for (const childRows of byChild.values()) {
    lines.push(`${childRows[0]?.childName} (id: ${childRows[0]?.childWorkspaceId})`);
    for (const row of childRows) {
      const label = row.prNumber === null ? (row.prUrl ?? 'no PR') : `#${row.prNumber}`;
      const detail =
        row.status === 'queued'
          ? row.queuePosition
            ? `queued (position ${row.queuePosition})`
            : 'starting now'
          : row.status === 'already_active'
            ? 'already queued or running'
            : `skipped: ${row.reason ?? 'not eligible'}`;
      lines.push(`  - ${label} ${detail}`);
    }
  }
  return lines.join('\n');
}
