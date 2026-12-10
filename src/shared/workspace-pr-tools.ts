import { z } from 'zod';
import { PRState } from './core/enums';
import { parseGitHubPRLink } from './github-pr-preview';

const canonicalPullRequestUrl = z.url().refine((url) => {
  const pr = parseGitHubPRLink(url);
  return pr !== null && url === `https://github.com/${pr.repo}/pull/${pr.number}`;
}, 'Use the canonical GitHub pull request URL (https://github.com/OWNER/REPO/pull/NUMBER).');

const prId = z.string().min(1);
const syncStatus = z.enum(['synced', 'pending']);
export const workspacePrListMaxLimit = 50;

export const linkPullRequestInputSchema = z.strictObject({ url: canonicalPullRequestUrl });

export const linkPullRequestResultSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.enum(['attached', 'already_linked']),
    prId,
    url: z.string(),
    syncStatus,
  }),
  z.object({ outcome: z.literal('detached'), prId, url: z.string() }),
  z.object({ outcome: z.literal('workspace_unavailable'), url: z.string() }),
]);

export const listLinkedPullRequestsInputSchema = z.strictObject({
  cursor: prId.optional().describe('The nextCursor returned by the previous page.'),
  limit: z.number().int().min(1).max(workspacePrListMaxLimit).default(20),
});

export const listLinkedPullRequestsResultSchema = z.object({
  items: z
    .array(
      z.object({
        url: z.string(),
        prId,
        number: z.number().int().positive().nullable(),
        title: z.string().nullable(),
        state: z.enum(PRState),
        syncStatus,
      })
    )
    .max(workspacePrListMaxLimit),
  nextCursor: prId.nullable(),
});
