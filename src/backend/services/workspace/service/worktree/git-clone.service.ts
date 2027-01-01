import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathExists } from '@/backend/lib/file-helpers';
import { execCommand, gitCommand } from '@/backend/lib/shell';
import { configService } from '@/backend/services/config.service';
import { createLogger } from '@/backend/services/logger.service';
import { parseGithubUrl } from '@/shared/github-url';

export { type GithubRepo, parseGithubUrl } from '@/shared/github-url';

const logger = createLogger('git-clone');
const GIT_CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const CLONE_COMPLETE_MARKER = 'factory-factory-clone-complete';

function cloneCompleteMarkerPath(clonePath: string): string {
  return join(clonePath, '.git', CLONE_COMPLETE_MARKER);
}

export type ExistingCloneStatus = 'valid_repo' | 'not_repo' | 'not_exists';

interface CloneDestination {
  path: string;
  status: ExistingCloneStatus;
}

interface CloneResult {
  success: boolean;
  output: string;
  error?: string;
}

interface InFlightClone {
  source: string;
  result: Promise<CloneResult>;
}

function cloneSourceIdentity(url: string): string {
  const github = parseGithubUrl(url);
  return github
    ? `github:${github.owner.toLowerCase()}/${github.repo.toLowerCase()}`
    : `raw:${url}`;
}

async function findCaseInsensitiveEntries(directory: string, name: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter((entry) => entry.toLowerCase() === name);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return [];
    }
    throw error;
  }
}

class GitCloneService {
  // Coordination is in-process and keyed by lexically resolved paths; aliases
  // such as symlinks to the same directory are not coordinated.
  private readonly clonesInFlight = new Map<string, InFlightClone>();
  private readonly inspectionsInFlight = new Map<string, Promise<ExistingCloneStatus>>();

  private inspectCloneDestination(destination: string): Promise<ExistingCloneStatus> {
    const clonePath = resolve(destination);
    const clone = this.clonesInFlight.get(clonePath);
    if (clone !== undefined) {
      return clone.result.then(() => this.inspectCloneDestination(destination));
    }
    const existing = this.inspectionsInFlight.get(clonePath);
    if (existing !== undefined) {
      return existing;
    }
    const inspection = this.checkExistingClone(destination).finally(() => {
      this.inspectionsInFlight.delete(clonePath);
    });
    this.inspectionsInFlight.set(clonePath, inspection);
    return inspection;
  }

  /**
   * Reuse existing clone paths regardless of GitHub URL casing. New clones use
   * lowercase owner/repo paths; existing directories are never renamed.
   */
  async getClonePath(reposDir: string, owner: string, repo: string): Promise<CloneDestination> {
    const canonicalPath = join(reposDir, owner.toLowerCase(), repo.toLowerCase());
    await this.clonesInFlight.get(resolve(canonicalPath))?.result;
    const candidates: string[] = [];
    for (const existingOwner of await findCaseInsensitiveEntries(reposDir, owner.toLowerCase())) {
      const ownerPath = join(reposDir, existingOwner);
      for (const existingRepo of await findCaseInsensitiveEntries(ownerPath, repo.toLowerCase())) {
        candidates.push(join(ownerPath, existingRepo));
      }
    }

    // Stable choice even if older imports already created multiple case variants.
    // Prefer the canonical clone, then other valid repositories over non-repos.
    candidates.sort();
    if (candidates.includes(canonicalPath)) {
      candidates.splice(candidates.indexOf(canonicalPath), 1);
      candidates.unshift(canonicalPath);
    }
    let firstCandidate: CloneDestination | undefined;
    for (const candidate of candidates) {
      const destination = {
        path: candidate,
        status: await this.inspectCloneDestination(candidate),
      };
      if (destination.status === 'valid_repo') {
        return destination;
      }
      firstCandidate ??= destination;
    }
    // Keep the caller's non-repository guard and reuse the selected path's status.
    return (
      firstCandidate ?? {
        path: canonicalPath,
        status: await this.inspectCloneDestination(canonicalPath),
      }
    );
  }

  /**
   * Check if the clone destination already exists and whether it's a valid git repo.
   */
  async checkExistingClone(clonePath: string): Promise<ExistingCloneStatus> {
    if (!(await pathExists(clonePath))) {
      return 'not_exists';
    }

    const result = await gitCommand(['rev-parse', '--git-dir'], clonePath);
    if (result.code !== 0) {
      return 'not_repo';
    }

    const cdupResult = await gitCommand(['rev-parse', '--show-cdup'], clonePath);
    if (cdupResult.code !== 0) {
      return 'not_repo';
    }

    if (cdupResult.stdout.trim() !== '') {
      return 'not_repo';
    }

    // A completed clone writes this marker after git clone succeeds, including
    // for legitimately empty repositories whose HEAD is still unborn. A clone
    // killed before completion leaves .git behind without the marker.
    if (await pathExists(cloneCompleteMarkerPath(clonePath))) {
      return 'valid_repo';
    }

    // Clones made before the marker existed are still valid when HEAD resolves.
    // An interrupted clone has an unborn or broken HEAD and must not be reused.
    const headResult = await gitCommand(['rev-parse', '--verify', '--quiet', 'HEAD'], clonePath);
    if (headResult.code !== 0) {
      return 'not_repo';
    }

    // A timeout can leave HEAD resolvable while the checkout is still missing
    // tracked files. Only accept an unmarked clone when the worktree is clean.
    const statusResult = await gitCommand(
      ['status', '--porcelain', '--untracked-files=no'],
      clonePath
    );
    return statusResult.code === 0 && statusResult.stdout.trim() === '' ? 'valid_repo' : 'not_repo';
  }

  /**
   * Clone a GitHub repo to the specified destination.
   * Creates parent directories as needed.
   * Accepts both HTTPS and SSH URLs (git handles both formats).
   */
  clone(url: string, destination: string): Promise<CloneResult> {
    const clonePath = resolve(destination);
    const source = cloneSourceIdentity(url);
    const existing = this.clonesInFlight.get(clonePath);
    if (existing !== undefined) {
      if (existing.source !== source) {
        return Promise.resolve({
          success: false,
          output: '',
          error: 'A different repository is already being cloned to this destination',
        });
      }
      return existing.result;
    }
    const pending = this.performClone(url, clonePath).finally(() => {
      this.clonesInFlight.delete(clonePath);
    });
    this.clonesInFlight.set(clonePath, { source, result: pending });
    return pending;
  }

  private async performClone(url: string, destination: string): Promise<CloneResult> {
    // Keep directory classification stable until its inspection finishes.
    await this.inspectionsInFlight.get(destination);
    // Ensure parent directory exists
    const parentDir = join(destination, '..');
    await mkdir(parentDir, { recursive: true });
    const destinationExistedBeforeClone = await pathExists(destination);
    // A caller may have resolved a missing destination before another clone completed.
    if (
      destinationExistedBeforeClone &&
      (await this.checkExistingClone(destination)) === 'valid_repo'
    ) {
      return { success: true, output: '' };
    }

    logger.info('Cloning repository', { url, destination });

    const result = await execCommand('git', ['clone', '--progress', url, destination], {
      env: {
        ...configService.getChildProcessEnv(),
        GCM_INTERACTIVE: 'never',
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
      },
      timeout: GIT_CLONE_TIMEOUT_MS,
    });

    if (result.code !== 0) {
      if (
        !destinationExistedBeforeClone &&
        (await this.checkExistingClone(destination)) !== 'valid_repo'
      ) {
        await rm(destination, { recursive: true, force: true });
      }

      const errorMsg = result.timedOut
        ? `Clone timed out after ${Math.round(GIT_CLONE_TIMEOUT_MS / 1000)} seconds`
        : result.stderr || result.stdout || 'Clone failed with no output';
      logger.error('Clone failed', { url, destination, error: errorMsg });
      return { success: false, output: result.stderr, error: errorMsg };
    }

    try {
      await writeFile(cloneCompleteMarkerPath(destination), 'complete\n', 'utf8');
    } catch (error) {
      const errorMsg = `Could not write clone completion marker: ${error instanceof Error ? error.message : String(error)}`;
      logger.error('Clone completion marker write failed', {
        url,
        destination,
        error: String(error),
      });
      if (!destinationExistedBeforeClone) {
        await rm(destination, { recursive: true, force: true });
      }
      return { success: false, output: result.stderr, error: errorMsg };
    }

    logger.info('Clone completed', { url, destination });
    return { success: true, output: result.stderr }; // git clone writes progress to stderr
  }
}

export const gitCloneService = new GitCloneService();
