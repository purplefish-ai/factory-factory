import { lstat, mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApplicationError } from '@/backend/lib/application-error';
import { pathExists } from '@/backend/lib/file-helpers';
import { execCommand, gitCommandC } from '@/backend/lib/shell';
import { configService } from '@/backend/services/config.service';
import { createLogger } from '@/backend/services/logger.service';
import { slugFromName } from './project-naming';
import { parseGitHubRemoteUrl } from './project-repository-inspector';
import { checkProjectLocation } from './project-root';

const logger = createLogger('new-repository');

const INITIAL_BRANCH = 'main';
const GIT_REMOTE_TIMEOUT_MS = 2 * 60 * 1000;
const INITIAL_COMMIT_MESSAGE = 'Initial commit';

/**
 * Author for the initial commit when git has no identity configured. Passed
 * with `-c` for that one commit; global and repository config are never written.
 */
export const FALLBACK_GIT_IDENTITY = Object.freeze({
  name: 'Factory Factory',
  email: 'noreply@factory-factory.invalid',
});

export interface NewRepositoryDestination {
  /** Where the repository would go: the checked real path of `<parent>/<slug>`. */
  path: string;
  /** The folder name, which is also the project slug and the GitHub repository name. */
  dirName: string;
  slug: string;
  exists: boolean;
  isEmpty: boolean;
  isGitRepository: boolean;
}

export interface CreatedRepository {
  path: string;
  usedFallbackIdentity: boolean;
  /**
   * Undoes this call only: removes the `.git` it added and the directory if it
   * created one, and never deletes anything else, so a file that appeared in
   * the meantime survives (the `rmdir` then fails and is ignored).
   */
  discard(): Promise<void>;
}

function invalidInput(message: string): ApplicationError {
  return new ApplicationError('INVALID_INPUT', message);
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function isSymbolicLink(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isSymbolicLink();
  } catch {
    return false;
  }
}

const FOLDER_HAS_FILES_MESSAGE =
  'That folder already has files. Choose another name or parent directory.';
const FOLDER_IS_REPOSITORY_MESSAGE =
  'That folder is already a git repository. Use Local Path to add it as a project.';

/** Never prompt: a push or lookup that needs credentials fails instead of hanging. */
function nonInteractiveGitEnv(): NodeJS.ProcessEnv {
  return {
    ...configService.getChildProcessEnv(),
    GCM_INTERACTIVE: 'never',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
  };
}

async function hasConfigured(repoPath: string, key: string): Promise<boolean> {
  const result = await gitCommandC(repoPath, ['config', key]);
  return result.code === 0 && result.stdout.trim() !== '';
}

export class NewRepositoryService {
  private readonly inFlight = new Set<string>();

  /** Resolves where `name` would go under `parentDir`, writing nothing. */
  async inspectDestination(parentDir: string, name: string): Promise<NewRepositoryDestination> {
    const slug = slugFromName(name);
    if (!slug) {
      throw invalidInput('Choose a name that includes letters or numbers.');
    }
    const location = checkProjectLocation(join(parentDir, slug), configService.getProjectRoot());
    if (!location.valid) {
      throw invalidInput(`Invalid repository path: ${location.error}`);
    }
    const path = location.path;
    // A link would make `git init` act on whatever it points at, not on this folder.
    if (await isSymbolicLink(path)) {
      throw new ApplicationError(
        'CONFLICT',
        `${path} is a symbolic link. Choose another name or parent directory.`
      );
    }
    const exists = await pathExists(path);
    if (exists && !(await isDirectory(path))) {
      throw new ApplicationError('CONFLICT', `${path} already exists and is not a folder.`);
    }
    const entries = exists ? await readdir(path) : [];
    return {
      path,
      dirName: slug,
      slug,
      exists,
      isEmpty: entries.length === 0,
      isGitRepository: exists && (await pathExists(join(path, '.git'))),
    };
  }

  /**
   * Creates `<parentDir>/<slug>` as a git repository on `main` with one empty
   * commit. The destination must be absent or an empty directory: this never
   * writes into a folder that already has files.
   */
  async create(parentDir: string, name: string): Promise<CreatedRepository> {
    const destination = await this.inspectDestination(parentDir, name);
    if (destination.isGitRepository) {
      throw new ApplicationError('CONFLICT', FOLDER_IS_REPOSITORY_MESSAGE);
    }
    if (!destination.isEmpty) {
      throw new ApplicationError('CONFLICT', FOLDER_HAS_FILES_MESSAGE);
    }
    if (this.inFlight.has(destination.path)) {
      throw new ApplicationError('CONFLICT', 'This project is already being created.');
    }
    this.inFlight.add(destination.path);
    const createdDirectory = !destination.exists;
    // Only metadata this call wrote is ever removed: set once `git init` is about to run.
    let ownsGitMetadata = false;
    const discard = () => this.discard(destination.path, createdDirectory, ownsGitMetadata);
    try {
      await mkdir(destination.path, { recursive: true });
      // Last look before writing: a repository that appeared since the check is not
      // ours to reinitialize, and not ours to remove if this call then fails.
      if (await pathExists(join(destination.path, '.git'))) {
        throw new ApplicationError('CONFLICT', FOLDER_IS_REPOSITORY_MESSAGE);
      }
      ownsGitMetadata = true;
      await this.initialize(destination.path);
      const usedFallbackIdentity = await this.commitInitial(destination.path);
      logger.info('Created repository', { path: destination.path, usedFallbackIdentity });
      return { path: destination.path, usedFallbackIdentity, discard };
    } catch (error) {
      await discard();
      throw error;
    } finally {
      this.inFlight.delete(destination.path);
    }
  }

  private async initialize(repoPath: string): Promise<void> {
    const modern = await execCommand('git', ['-C', repoPath, 'init', '-b', INITIAL_BRANCH]);
    if (modern.code === 0) {
      return;
    }
    // Git before 2.28 has no `init -b`.
    const legacy = await execCommand('git', ['-C', repoPath, 'init']);
    if (legacy.code !== 0) {
      throw new Error(
        `Failed to create the repository: ${(legacy.stderr || legacy.stdout).trim()}`
      );
    }
    const head = await gitCommandC(repoPath, [
      'symbolic-ref',
      'HEAD',
      `refs/heads/${INITIAL_BRANCH}`,
    ]);
    if (head.code !== 0) {
      throw new Error(`Failed to name the first branch: ${(head.stderr || head.stdout).trim()}`);
    }
  }

  /** Returns whether the fallback author was needed. */
  private async commitInitial(repoPath: string): Promise<boolean> {
    const missing: string[] = [];
    if (!(await hasConfigured(repoPath, 'user.name'))) {
      missing.push('-c', `user.name=${FALLBACK_GIT_IDENTITY.name}`);
    }
    if (!(await hasConfigured(repoPath, 'user.email'))) {
      missing.push('-c', `user.email=${FALLBACK_GIT_IDENTITY.email}`);
    }
    const result = await execCommand('git', [
      '-C',
      repoPath,
      ...missing,
      // Never wait on a signing prompt or a global hook for a commit with no content.
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '--no-verify',
      '-m',
      INITIAL_COMMIT_MESSAGE,
    ]);
    if (result.code !== 0) {
      throw new Error(
        `Failed to create the first commit: ${(result.stderr || result.stdout).trim()}`
      );
    }
    return missing.length > 0;
  }

  /**
   * Pushes the first branch to `origin` for a project whose repository exists
   * but is empty, the state a failed `gh repo create --push` leaves behind. It
   * refuses when `origin` already has branches, so it can never overwrite or
   * extend a remote someone else has been using. `expected` is the repository the
   * project is recorded against; an `origin` that points elsewhere is refused.
   */
  async pushFirstBranch(
    repoPath: string,
    expected: { owner: string; repo: string }
  ): Promise<void> {
    const env = nonInteractiveGitEnv();
    // Only the repository the project is recorded against; any other origin is left alone.
    // The URL as configured, not as rewritten by `insteadOf` rules.
    const origin = await gitCommandC(repoPath, ['config', '--get', 'remote.origin.url']);
    const actual = origin.code === 0 ? parseGitHubRemoteUrl(origin.stdout.trim()) : null;
    if (
      !actual ||
      actual.owner.toLowerCase() !== expected.owner.toLowerCase() ||
      actual.repo.toLowerCase() !== expected.repo.toLowerCase()
    ) {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        `origin is not ${expected.owner}/${expected.repo}, so nothing was pushed.`
      );
    }
    const listing = await execCommand('git', ['-C', repoPath, 'ls-remote', '--heads', 'origin'], {
      env,
      timeout: GIT_REMOTE_TIMEOUT_MS,
    });
    if (listing.code !== 0) {
      throw new Error(`Couldn't reach origin: ${(listing.stderr || listing.stdout).trim()}`);
    }
    if (listing.stdout.trim() !== '') {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        'origin already has branches, so nothing was pushed.'
      );
    }
    const branch = (await gitCommandC(repoPath, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim();
    if (!branch) {
      throw new Error('The repository has no current branch to push.');
    }
    const push = await execCommand('git', ['-C', repoPath, 'push', '-u', 'origin', branch], {
      env,
      timeout: GIT_REMOTE_TIMEOUT_MS,
    });
    if (push.code !== 0) {
      throw new Error(`Push failed: ${(push.stderr || push.stdout).trim()}`);
    }
  }

  private async discard(
    repoPath: string,
    createdDirectory: boolean,
    ownsGitMetadata: boolean
  ): Promise<void> {
    try {
      if (ownsGitMetadata) {
        await rm(join(repoPath, '.git'), { recursive: true, force: true });
      }
      if (createdDirectory) {
        await rmdir(repoPath);
      }
    } catch (error) {
      logger.warn('Could not fully remove a repository that was not registered', {
        path: repoPath,
        error,
      });
    }
  }
}

/** Construct once in the composition root (`src/backend/app-context.ts`). */
export function createNewRepositoryService(): NewRepositoryService {
  return new NewRepositoryService();
}
