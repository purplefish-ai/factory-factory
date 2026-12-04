import { parseGitHubPRLink } from '@/shared/github-pr-preview';
import type { GithubRepo } from '@/shared/github-url';
import { recentPullRequestsSchema } from './schemas';

const PAGE_SIZE = 100;
const MAX_WINDOW_MS = 15 * 60_000;
const PROJECTION =
  'map({url: .html_url, number, createdAt: .created_at, headRef: .head.ref, baseRef: .base.ref, headRepo: .head.repo.full_name, baseRepo: .base.repo.full_name})';

export interface RecentPullRequestLookup {
  repository: GithubRepo;
  headBranch: string;
  baseBranch: string;
  startedAt: Date;
  completedAt: Date;
  signal: AbortSignal;
}

export async function findRecentlyCreatedPR(
  { repository, headBranch, baseBranch, startedAt, completedAt, signal }: RecentPullRequestLookup,
  read: (args: string[]) => Promise<{ stdout: string }>
): Promise<string | null> {
  const duration = completedAt.getTime() - startedAt.getTime();
  // A PR dated to a partial start second may already have existed when the tool started.
  const firstSecond = Math.ceil(startedAt.getTime() / 1000);
  const lastSecond = Math.floor(completedAt.getTime() / 1000);
  if (
    !Number.isFinite(duration) ||
    duration < 0 ||
    duration > MAX_WINDOW_MS ||
    firstSecond > lastSecond
  ) {
    return null;
  }

  const { owner, repo } = repository;
  const fullName = `${owner}/${repo}`;
  signal.throwIfAborted();
  const { stdout } = await read([
    'api',
    `repos/${fullName}/pulls`,
    '--method',
    'GET',
    '--hostname',
    'github.com',
    '--raw-field',
    'state=all',
    '--raw-field',
    `head=${owner}:${headBranch}`,
    '--raw-field',
    `base=${baseBranch}`,
    '--raw-field',
    'sort=created',
    '--raw-field',
    'direction=desc',
    '--raw-field',
    `per_page=${PAGE_SIZE}`,
    '--jq',
    PROJECTION,
  ]);
  signal.throwIfAborted();

  const candidates = parseCandidates(stdout);
  if (!candidates || candidates.length >= PAGE_SIZE) {
    return null;
  }
  const expectedRepo = fullName.toLowerCase();
  const matches = candidates.filter((candidate) => {
    const createdSecond = Date.parse(candidate.createdAt) / 1000;
    if (
      candidate.headRef !== headBranch ||
      candidate.baseRef !== baseBranch ||
      candidate.headRepo?.toLowerCase() !== expectedRepo ||
      candidate.baseRepo?.toLowerCase() !== expectedRepo ||
      !(firstSecond <= createdSecond && createdSecond <= lastSecond)
    ) {
      return false;
    }
    const link = parseGitHubPRLink(candidate.url);
    return (
      link?.repo.toLowerCase() === expectedRepo &&
      link.number === candidate.number &&
      candidate.url === `https://github.com/${link.repo}/pull/${link.number}`
    );
  });
  return matches.length === 1 ? (matches[0]?.url ?? null) : null;
}

function parseCandidates(stdout: string) {
  try {
    const data: unknown = JSON.parse(stdout);
    const result = recentPullRequestsSchema.safeParse(data);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
