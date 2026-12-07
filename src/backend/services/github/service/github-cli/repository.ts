import { execCommand } from '@/backend/lib/shell';
import { GH_TIMEOUT_MS, ghExecLimit } from './constants';

export type RepositoryVisibility = 'private' | 'public';
export type RepositoryAvailability = 'available' | 'taken' | 'unknown';

const GH_MISSING_MESSAGE =
  'GitHub CLI (gh) is not installed. Install it from https://cli.github.com';

function isMissingCli(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('ENOENT') || message.includes('not found');
}

/** The first URL `gh repo create` prints, which is the new repository's address. */
function parseRepositoryUrl(stdout: string): string | null {
  const match = stdout.match(/https:\/\/github\.com\/[^\s]+/);
  return match ? match[0] : null;
}

/**
 * Whether `owner/name` is free on GitHub. A failure that is not a clear
 * "not found" (offline, rate limit, no login) is `unknown`, so a check that
 * cannot answer never blocks creation; the create itself still reports it.
 */
export async function checkRepositoryAvailability(
  owner: string,
  name: string
): Promise<RepositoryAvailability> {
  try {
    const result = await ghExecLimit(() =>
      execCommand('gh', ['repo', 'view', `${owner}/${name}`, '--json', 'name'], {
        timeout: GH_TIMEOUT_MS.repositoryLookup,
      })
    );
    if (result.code === 0) {
      return 'taken';
    }
    return /could not resolve to a repository|not found/i.test(result.stderr)
      ? 'available'
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Creates a repository named `name` under the authenticated account, adds it as
 * `origin` of the repository at `repoPath` and pushes its current branch. With
 * no owner argument `gh` uses the signed-in user, which is how the first
 * version stays personal-only. Throws `gh`'s own message on failure.
 */
export async function createGithubRepository(input: {
  repoPath: string;
  name: string;
  visibility: RepositoryVisibility;
}): Promise<{ url: string | null }> {
  let result: Awaited<ReturnType<typeof execCommand>>;
  try {
    result = await ghExecLimit(() =>
      execCommand(
        'gh',
        [
          'repo',
          'create',
          input.name,
          input.visibility === 'public' ? '--public' : '--private',
          '--source',
          input.repoPath,
          '--remote',
          'origin',
          '--push',
        ],
        { timeout: GH_TIMEOUT_MS.repositoryCreate }
      )
    );
  } catch (error) {
    throw new Error(isMissingCli(error) ? GH_MISSING_MESSAGE : errorMessage(error));
  }
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new Error(
      result.timedOut ? 'GitHub did not respond in time' : detail || 'gh could not create it'
    );
  }
  return { url: parseRepositoryUrl(result.stdout) ?? parseRepositoryUrl(result.stderr) };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
