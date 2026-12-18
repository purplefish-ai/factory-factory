import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { GitClientFactory } from '@/backend/clients/git.client';
import { ApplicationError } from '@/backend/lib/application-error';
import { pathExists } from '@/backend/lib/file-helpers';
import { gitCommand } from '@/backend/lib/shell';
import { createLogger } from '@/backend/services/logger.service';
import {
  getStats,
  type WorkspaceGitStats,
  workspaceGitStateService,
} from '@/backend/services/workspace-git-state.service';
import type { WorkspaceInitGuard } from '@/shared/workspace-init-retry';
import {
  type ArchivedPathSummary,
  commitWorkingTreeAside,
  readHeadBranch,
  resolveCommit,
  summarizeSnapshotPaths,
} from './archive-snapshot-git';
import { parseGitHubRemoteUrl } from './project-repository-inspector';
import { detachWorktreeDirectory } from './worktree-trash';
import { worktreeTrashReclaimer } from './worktree-trash-reclaimer.service';

const logger = createLogger('git-ops');

export type { WorkspaceGitStats };

interface ProjectPaths {
  repoPath: string;
  worktreeBasePath: string;
}

interface ArchiveSnapshotOptions {
  /** Private ref left pointing at the snapshot. */
  ref: string;
  message: string;
  /** The workspace's own branch; only it may receive the snapshot commit. */
  workspaceBranch: string | null;
  removeGitIndexLock?: boolean;
}

export interface ArchiveSnapshot {
  /** The snapshot commit; null when the worktree has no commit to point at. */
  sha: string | null;
  /** How uncommitted changes were captured: none, onto the branch, or aside. */
  capture: 'none' | 'branch' | 'private';
  /** What the snapshot commit changed, when it captured anything. */
  changes: ArchivedPathSummary | null;
}

/**
 * What a worktree has checked out. Fields are null when Git exits non-zero or
 * can't answer; the call rejects if Git cannot be spawned at all.
 */
export interface WorktreeCheckoutIdentity {
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
  headSha: string | null;
  /** Staged, unstaged or untracked changes in the working tree. */
  hasLocalChanges: boolean | null;
  /** GitHub repository of the `origin` remote. */
  origin: { owner: string; repo: string } | null;
}

/** Private namespace for refs the app writes without touching branches. */
export const APP_PRIVATE_REF_PREFIX = 'refs/factory-factory/';

/** Keeps an archived workspace's final state reachable after its worktree is gone. */
export function archiveSnapshotRef(workspaceId: string): string {
  return `${APP_PRIVATE_REF_PREFIX}archive/${workspaceId}`;
}
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function assertAppPrivateRef(ref: string): void {
  if (!(ref.startsWith(APP_PRIVATE_REF_PREFIX) && /^[A-Za-z0-9/_-]+$/.test(ref))) {
    throw new ApplicationError('INTERNAL_ERROR', `Refusing to write non-private ref: ${ref}`);
  }
}

/** Parse `git status --porcelain=v2 --branch` output. */
function parsePorcelainV2Status(
  stdout: string
): Pick<WorktreeCheckoutIdentity, 'branch' | 'headSha' | 'hasLocalChanges'> {
  let branch: string | null = null;
  let headSha: string | null = null;
  let hasLocalChanges = false;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length).trim();
      headSha = COMMIT_SHA_PATTERN.test(oid) ? oid : null;
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      branch = head && head !== '(detached)' ? head : null;
    } else if (line.length > 0 && !line.startsWith('#')) {
      hasLocalChanges = true;
    }
  }
  return { branch, headSha, hasLocalChanges };
}

function assertCommitSha(sha: string): void {
  if (!COMMIT_SHA_PATTERN.test(sha)) {
    throw new ApplicationError('INTERNAL_ERROR', `Invalid commit SHA: ${sha}`);
  }
}

class GitOpsService {
  private normalizeBranchName(branchName: string): string {
    if (branchName.startsWith('origin/')) {
      return branchName.slice('origin/'.length);
    }
    if (branchName.startsWith('refs/heads/')) {
      return branchName.slice('refs/heads/'.length);
    }
    return branchName;
  }

  async getWorkspaceGitStats(
    worktreePath: string,
    defaultBranch: string
  ): Promise<WorkspaceGitStats | null> {
    const snapshot = await workspaceGitStateService.getSnapshot({ worktreePath, defaultBranch });
    return getStats(snapshot);
  }

  /**
   * Stats recomputed from the worktree as it is now. The watcher invalidates
   * the cache only after a debounce, and some platforms rely on a TTL, so a
   * caller that knows the worktree just changed must not trust the cache.
   */
  refreshWorkspaceGitStats(
    worktreePath: string,
    defaultBranch: string
  ): Promise<WorkspaceGitStats | null> {
    workspaceGitStateService.invalidate(worktreePath);
    return this.getWorkspaceGitStats(worktreePath, defaultBranch);
  }

  /**
   * Already-computed stats for a worktree, or null when none are cached.
   *
   * Never spawns `git`. For callers that must answer without waiting on a
   * recompute; see {@link WorkspaceGitStateService.getCachedSnapshot}.
   */
  getCachedWorkspaceGitStats(
    worktreePath: string,
    defaultBranch: string
  ): WorkspaceGitStats | null {
    const snapshot = workspaceGitStateService.getCachedSnapshot({ worktreePath, defaultBranch });
    return snapshot ? getStats(snapshot) : null;
  }

  /**
   * Check if a path is a valid git repository (worktree or regular repo).
   * Returns true if git commands can be run in this directory.
   */
  async isValidGitRepo(worktreePath: string): Promise<boolean> {
    const result = await gitCommand(['rev-parse', '--git-dir'], worktreePath);
    return result.code === 0;
  }

  private async resolveIndexLockPath(worktreePath: string): Promise<string> {
    const gitDirResult = await gitCommand(['rev-parse', '--absolute-git-dir'], worktreePath);
    const gitDir = gitDirResult.stdout.trim();
    if (gitDirResult.code !== 0 || gitDir.length === 0) {
      throw new ApplicationError('INTERNAL_ERROR', 'Failed to resolve Git index lock', {
        cause: gitDirResult,
      });
    }
    return path.join(path.resolve(worktreePath, gitDir), 'index.lock');
  }

  private async createGitOperationError(
    worktreePath: string,
    result: Awaited<ReturnType<typeof gitCommand>>,
    fallbackMessage: string
  ): Promise<ApplicationError> {
    try {
      const indexLockPath = await this.resolveIndexLockPath(worktreePath);
      if (await pathExists(indexLockPath)) {
        return new ApplicationError(
          'CONFLICT',
          'Git is locked. Another Git operation may be running, or an earlier operation may have stopped unexpectedly.',
          {
            cause: result,
            kind: 'GIT_INDEX_LOCKED',
          }
        );
      }
    } catch {
      // Classification is best-effort. Preserve the original Git failure when
      // the worktree's Git metadata cannot be inspected safely.
    }

    return new ApplicationError('INTERNAL_ERROR', fallbackMessage, { cause: result });
  }

  private async removeGitIndexLock(worktreePath: string): Promise<void> {
    const indexLockPath = await this.resolveIndexLockPath(worktreePath);
    try {
      await fs.rm(indexLockPath, { force: true });
    } catch (error) {
      throw new ApplicationError('INTERNAL_ERROR', 'Failed to remove Git index lock', {
        cause: error,
      });
    }
  }

  /**
   * Snapshot the worktree for archive and point `options.ref` at it, so the
   * work stays reachable after the worktree is removed. Uncommitted changes are
   * committed onto the branch (hooks skipped) only when HEAD is on the
   * workspace's own branch; otherwise they are committed aside without moving
   * any branch, HEAD or the index. A clean tree's snapshot is HEAD.
   */
  async snapshotForArchive(
    worktreePath: string,
    options: ArchiveSnapshotOptions
  ): Promise<ArchiveSnapshot> {
    assertAppPrivateRef(options.ref);
    // A corrupted worktree (for example a removed .git file) has nothing Git can snapshot.
    if (!(await this.isValidGitRepo(worktreePath))) {
      return { sha: null, capture: 'none', changes: null };
    }

    if (options.removeGitIndexLock) {
      await this.removeGitIndexLock(worktreePath);
    }

    const statusResult = await gitCommand(['status', '--porcelain'], worktreePath);
    if (statusResult.code !== 0) {
      throw new ApplicationError('INTERNAL_ERROR', 'Git status failed', {
        cause: statusResult,
      });
    }

    const head = await resolveCommit(worktreePath, 'HEAD');
    if (statusResult.stdout.trim().length === 0) {
      if (head) {
        await this.writePrivateRef(worktreePath, options.ref, head);
      }
      return { sha: head, capture: 'none', changes: null };
    }

    const branch = await readHeadBranch(worktreePath);
    const onWorkspaceBranch =
      branch !== null &&
      options.workspaceBranch !== null &&
      branch === this.normalizeBranchName(options.workspaceBranch);
    let sha: string;
    try {
      sha = onWorkspaceBranch
        ? await this.commitOnCurrentBranch(worktreePath, options.message)
        : await commitWorkingTreeAside(worktreePath, head, options.message);
    } finally {
      workspaceGitStateService.invalidate(worktreePath);
    }
    await this.writePrivateRef(worktreePath, options.ref, sha);
    return {
      sha,
      capture: onWorkspaceBranch ? 'branch' : 'private',
      changes: await summarizeSnapshotPaths(worktreePath, sha),
    };
  }

  private async commitOnCurrentBranch(worktreePath: string, message: string): Promise<string> {
    const addResult = await gitCommand(['add', '-A'], worktreePath);
    if (addResult.code !== 0) {
      throw await this.createGitOperationError(worktreePath, addResult, 'Git add failed');
    }
    const commitResult = await gitCommand(['commit', '-m', message, '--no-verify'], worktreePath);
    if (commitResult.code !== 0) {
      throw await this.createGitOperationError(worktreePath, commitResult, 'Git commit failed');
    }
    const sha = await resolveCommit(worktreePath, 'HEAD');
    if (!sha) {
      throw new ApplicationError('INTERNAL_ERROR', 'Git commit left HEAD unresolved');
    }
    return sha;
  }

  /** The commit a private ref points at, or null when the ref does not exist. */
  async readPrivateRef(cwd: string, ref: string): Promise<string | null> {
    assertAppPrivateRef(ref);
    const commit = await resolveCommit(cwd, ref);
    if (commit) {
      return commit;
    }
    // rev-parse also returns 1 for malformed refs and missing target objects.
    // Only a clean enumeration with no matching ref establishes that it is absent.
    const refs = await gitCommand(['for-each-ref', '--format=%(refname)', ref], cwd);
    if (refs.code !== 0 || refs.stderr.trim() || refs.stdout.split(/\r?\n/).includes(ref)) {
      throw new ApplicationError('INTERNAL_ERROR', `Unable to verify archive ref ${ref}`, {
        cause: refs,
      });
    }
    return null;
  }

  private async writePrivateRef(cwd: string, ref: string, sha: string): Promise<void> {
    assertCommitSha(sha);
    const result = await gitCommand(['update-ref', ref, sha], cwd);
    if (result.code !== 0) {
      throw new ApplicationError('INTERNAL_ERROR', `Failed to write ref ${ref}`, {
        cause: result,
      });
    }
  }

  async removeWorktree(
    worktreePath: string,
    project: ProjectPaths,
    guard?: WorkspaceInitGuard
  ): Promise<void> {
    const gitClient = GitClientFactory.forProject({
      repoPath: project.repoPath,
      worktreeBasePath: project.worktreeBasePath,
    });
    const worktreeName = path.basename(worktreePath);
    const expectedWorktreePath = path.resolve(worktreePath);
    const configuredWorktreePath = path.resolve(gitClient.getWorktreePath(worktreeName));

    if (expectedWorktreePath !== configuredWorktreePath) {
      throw new Error('Refusing to remove worktree because requested path does not match project');
    }

    // Git records real paths. Resolve the base separately so a missing worktree
    // still matches its registration and can be removed through Git.
    let canonicalBase: string | null = null;
    try {
      canonicalBase = await fs.realpath(path.dirname(expectedWorktreePath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      logger.warn(
        'Cannot resolve worktree base; checking only the configured path. Restore missing base symlinks to clean up canonical Git registrations.',
        { worktreePath, worktreeBasePath: path.dirname(expectedWorktreePath) }
      );
    }
    const canonicalWorktreePath = canonicalBase
      ? path.join(canonicalBase, worktreeName)
      : expectedWorktreePath;
    const registeredWorktree = (await gitClient.listWorktreesWithBranches()).find(
      (entry) => path.resolve(entry.path) === canonicalWorktreePath
    );
    if (registeredWorktree?.locked) {
      // `git worktree remove` refuses a locked worktree; refuse it before moving.
      throw new Error(`Refusing to remove a locked worktree: ${registeredWorktree.path}`);
    }
    const directoryPresent = await worktreeEntryExists(worktreePath);
    if (!(directoryPresent || registeredWorktree)) {
      workspaceGitStateService.remove(worktreePath);
      return;
    }

    try {
      await guard?.check();
      guard?.assertCurrent();
      await workspaceGitStateService.withWatchersSuspended(worktreePath, async () => {
        // Detach first, so the path is intact or gone and never half-deleted,
        // then drop the registration. A retry after a failed Git step finds
        // the directory gone and only removes the registration.
        if (directoryPresent) {
          await this.detachDirectory(worktreePath, canonicalBase);
        }
        if (registeredWorktree) {
          if (await worktreeEntryExists(registeredWorktree.path)) {
            // Git would delete it under the command deadline; never let it.
            throw new Error('Refusing to remove a worktree registration whose directory remains');
          }
          await gitClient.removeWorktreeRegistration(registeredWorktree.path);
        }
      });
    } catch (error) {
      // A later snapshot read reinstalls watchers if the worktree survives.
      workspaceGitStateService.invalidate(worktreePath);
      throw error;
    }
  }

  private async detachDirectory(worktreePath: string, canonicalBase: string | null): Promise<void> {
    const result = await detachWorktreeDirectory(worktreePath, canonicalBase);
    if (result.kind === 'moved') {
      worktreeTrashReclaimer.wake();
      return;
    }
    logger.warn('Deleted worktree in place because it could not be moved to the trash', {
      worktreePath,
      error:
        result.moveError instanceof Error ? result.moveError.message : String(result.moveError),
    });
  }

  async ensureBaseBranchExists(
    project: ProjectPaths,
    baseBranch: string,
    defaultBranch: string
  ): Promise<void> {
    const gitClient = GitClientFactory.forProject({
      repoPath: project.repoPath,
      worktreeBasePath: project.worktreeBasePath,
    });

    // Check if this is a blank repository (no commits yet)
    const isBlank = await gitClient.isBlankRepository();
    if (isBlank) {
      // Skip validation for blank repositories - the worktree creation will handle initialization
      return;
    }

    const normalizedBranch = this.normalizeBranchName(baseBranch);

    const branchExists = await gitClient.branchExists(normalizedBranch);
    if (branchExists) {
      return;
    }

    const remoteBranchExists = await gitClient.branchExists(`origin/${normalizedBranch}`);
    if (!remoteBranchExists) {
      throw new Error(
        `Branch '${baseBranch}' does not exist. Please specify an existing branch or leave empty to use the default branch '${defaultBranch}'.`
      );
    }
  }

  /** Absence preflight only: this does not reserve a path or prove later creation ownership. */
  async prepareWorktreeCreation(project: ProjectPaths, worktreeName: string) {
    const gitClient = GitClientFactory.forProject(project);
    const worktreePath = gitClient.getWorktreePath(worktreeName);
    if (await worktreeEntryExists(worktreePath)) {
      throw new Error('Refusing event creation at a preexisting worktree path');
    }
    // Git creation also ensures this base; retain its identity for later absence inspection.
    await fs.mkdir(project.worktreeBasePath, { recursive: true });
    const canonicalBasePath = await fs.realpath(project.worktreeBasePath);
    if (!(await this.confirmWorktreeAbsent(worktreePath, project, canonicalBasePath))) {
      throw new Error('Refusing event creation at a retained Git worktree registration');
    }
    return { worktreePath, canonicalBasePath };
  }

  async confirmWorktreeAbsent(
    worktreePath: string,
    project: ProjectPaths,
    expectedCanonicalBase: string
  ): Promise<boolean> {
    const gitClient = GitClientFactory.forProject(project);
    const name = path.basename(worktreePath);
    if (path.resolve(worktreePath) !== path.resolve(gitClient.getWorktreePath(name))) {
      throw new Error('Worktree candidate does not match the configured project path');
    }
    if (await worktreeEntryExists(worktreePath)) {
      return false;
    }
    const canonicalBase = await fs.realpath(project.worktreeBasePath);
    if (canonicalBase !== expectedCanonicalBase) {
      throw new Error('Worktree base identity changed during creation');
    }
    const canonicalPath = path.join(canonicalBase, name);
    const entries = await gitClient.listWorktreesWithBranches();
    return !entries.some((entry) => path.resolve(entry.path) === canonicalPath);
  }

  async createWorktree(
    project: ProjectPaths,
    worktreeName: string,
    baseBranch: string,
    options: { branchPrefix?: string; workspaceName: string; guard?: WorkspaceInitGuard }
  ): Promise<{ worktreePath: string; branchName: string }> {
    const gitClient = GitClientFactory.forProject({
      repoPath: project.repoPath,
      worktreeBasePath: project.worktreeBasePath,
    });

    const worktreePath = gitClient.getWorktreePath(worktreeName);
    try {
      const worktreeInfo = await gitClient.createWorktree(worktreeName, baseBranch, options);
      return { worktreePath, branchName: worktreeInfo.branchName };
    } finally {
      workspaceGitStateService.invalidate(worktreePath);
    }
  }

  async createWorktreeFromExistingBranch(
    project: ProjectPaths,
    worktreeName: string,
    branchRef: string,
    guard?: WorkspaceInitGuard
  ): Promise<{ worktreePath: string; branchName: string }> {
    const gitClient = GitClientFactory.forProject({
      repoPath: project.repoPath,
      worktreeBasePath: project.worktreeBasePath,
    });

    const worktreePath = gitClient.getWorktreePath(worktreeName);
    try {
      const worktreeInfo = await gitClient.createWorktreeFromExistingBranch(
        worktreeName,
        branchRef,
        guard ? { guard } : undefined
      );
      return { worktreePath, branchName: worktreeInfo.branchName };
    } finally {
      workspaceGitStateService.invalidate(worktreePath);
    }
  }

  async isBranchCheckedOut(project: ProjectPaths, branchName: string): Promise<boolean> {
    const gitClient = GitClientFactory.forProject({
      repoPath: project.repoPath,
      worktreeBasePath: project.worktreeBasePath,
    });

    const normalizedBranch = this.normalizeBranchName(branchName);
    const worktrees = await gitClient.listWorktreesWithBranches();
    let worktreeBasePath = path.resolve(project.worktreeBasePath);
    try {
      worktreeBasePath = await fs.realpath(worktreeBasePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      logger.warn(
        'Cannot resolve worktree base for branch checkout check; matching configured path',
        {
          worktreeBasePath,
        }
      );
    }
    const basePrefix = `${worktreeBasePath}${path.sep}`;
    const repoPath = path.resolve(project.repoPath);

    return worktrees.some(
      (worktree) =>
        worktree.branchName &&
        this.normalizeBranchName(worktree.branchName) === normalizedBranch &&
        path.resolve(worktree.path).startsWith(basePrefix) &&
        path.resolve(worktree.path) !== repoPath
    );
  }

  /**
   * Work that archiving would leave only in the archive snapshot, read from the
   * worktree now and never from a cache. A value is null when git could not
   * answer, which callers must treat as "may have work", not as "none".
   *
   * `hasUnpushedCommits` counts commits reachable from HEAD that no
   * remote-tracking ref reaches. A repository with no remote therefore reports
   * its commits as unpushed, which errs toward keeping the workspace. So does a
   * squash-merged branch whose remote branch was deleted and pruned, unless
   * the caller passes `savedHeads`: commits reachable from one of those (the
   * recorded head of a merged pull request) count as saved. Heads this
   * repository does not have are ignored, so they grant no exemption.
   *
   * Submodule changes count as uncommitted. Ignored files are not looked at:
   * archiving removes them, as a manual archive does.
   */
  async getUnsavedWork(
    worktreePath: string,
    savedHeads: string[] = []
  ): Promise<{ hasUncommitted: boolean | null; hasUnpushedCommits: boolean | null }> {
    const known: string[] = [];
    for (const sha of new Set(savedHeads)) {
      if (COMMIT_SHA_PATTERN.test(sha) && (await this.hasCommit(worktreePath, sha))) {
        known.push(sha);
      }
    }
    const [status, unpushed] = await Promise.all([
      gitCommand(
        [
          '--no-optional-locks',
          'status',
          '--porcelain=v2',
          '--untracked-files=normal',
          '--ignore-submodules=none',
        ],
        worktreePath
      ),
      gitCommand(['rev-list', '--count', 'HEAD', '--not', '--remotes', ...known], worktreePath),
    ]);
    const count = unpushed.code === 0 ? Number(unpushed.stdout.trim()) : Number.NaN;
    return {
      hasUncommitted: status.code === 0 ? status.stdout.trim().length > 0 : null,
      hasUnpushedCommits: Number.isSafeInteger(count) ? count > 0 : null,
    };
  }

  async getCheckoutIdentity(worktreePath: string): Promise<WorktreeCheckoutIdentity> {
    // One `git status` reads branch, HEAD and changes from a single snapshot, so
    // a concurrent branch switch can't mix values from two different states.
    // --no-optional-locks keeps it from refreshing the index (and taking
    // index.lock) under an agent working in the same worktree.
    const [status, origin] = await Promise.all([
      gitCommand(
        ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal'],
        worktreePath
      ),
      gitCommand(['remote', 'get-url', 'origin'], worktreePath),
    ]);
    return {
      ...(status.code === 0
        ? parsePorcelainV2Status(status.stdout)
        : { branch: null, headSha: null, hasLocalChanges: null }),
      origin: origin.code === 0 ? parseGitHubRemoteUrl(origin.stdout.trim()) : null,
    };
  }

  /** True when `ancestor` is `descendant` or reachable from it; false if either is missing. */
  async isAncestorCommit(
    worktreePath: string,
    ancestor: string,
    descendant: string
  ): Promise<boolean> {
    assertCommitSha(ancestor);
    assertCommitSha(descendant);
    const result = await gitCommand(
      ['merge-base', '--is-ancestor', ancestor, descendant],
      worktreePath
    );
    return result.code === 0;
  }

  async hasCommit(worktreePath: string, sha: string): Promise<boolean> {
    assertCommitSha(sha);
    const result = await gitCommand(['cat-file', '-e', `${sha}^{commit}`], worktreePath);
    return result.code === 0;
  }

  /**
   * Fetch a pull request's head from `origin` into an app-private ref. Leaves
   * the working tree, index, branches and FETCH_HEAD alone, so an agent working
   * in the same worktree is unaffected. `refs/pull/<n>/head` also covers PRs
   * opened from forks.
   */
  async fetchPullRequestHead(worktreePath: string, prNumber: number, ref: string): Promise<void> {
    assertAppPrivateRef(ref);
    if (!(Number.isInteger(prNumber) && prNumber > 0)) {
      throw new ApplicationError('INTERNAL_ERROR', `Invalid pull request number: ${prNumber}`);
    }
    const result = await gitCommand(
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        'origin',
        `+refs/pull/${prNumber}/head:${ref}`,
      ],
      worktreePath
    );
    if (result.code !== 0) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        `Failed to fetch pull request head: ${(result.stderr || result.stdout).trim()}`,
        { cause: result }
      );
    }
  }

  async deletePrivateRef(worktreePath: string, ref: string): Promise<void> {
    assertAppPrivateRef(ref);
    const result = await gitCommand(['update-ref', '-d', ref], worktreePath);
    if (result.code !== 0) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        `Failed to delete ref ${ref}: ${(result.stderr || result.stdout).trim()}`,
        { cause: result }
      );
    }
  }
}

export const gitOpsService = new GitOpsService();

async function worktreeEntryExists(worktreePath: string): Promise<boolean> {
  try {
    await fs.lstat(worktreePath);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
