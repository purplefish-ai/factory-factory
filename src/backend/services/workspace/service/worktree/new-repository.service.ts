import { mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ApplicationError } from '@/backend/lib/application-error';
import { pathExists } from '@/backend/lib/file-helpers';
import { execCommand, gitCommandC } from '@/backend/lib/shell';
import { configService } from '@/backend/services/config.service';
import { createLogger } from '@/backend/services/logger.service';
import { slugFromName } from './project-naming';
import { checkProjectLocation } from './project-root';

const logger = createLogger('new-repository');

const INITIAL_BRANCH = 'main';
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
    if (!destination.isEmpty || destination.isGitRepository) {
      throw new ApplicationError(
        'CONFLICT',
        'That folder already has files. Use Local Path to add it as a project.'
      );
    }
    if (this.inFlight.has(destination.path)) {
      throw new ApplicationError('CONFLICT', 'This project is already being created.');
    }
    this.inFlight.add(destination.path);
    const createdDirectory = !destination.exists;
    const discard = () => this.discard(destination.path, createdDirectory);
    try {
      await mkdir(destination.path, { recursive: true });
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

  private async discard(repoPath: string, createdDirectory: boolean): Promise<void> {
    try {
      await rm(join(repoPath, '.git'), { recursive: true, force: true });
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
