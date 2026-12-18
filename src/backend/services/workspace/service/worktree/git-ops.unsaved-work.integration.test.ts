import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitOpsService } from './git-ops.service';

const execFileAsync = promisify(execFile);

let root: string;
let origin: string;
let work: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'protocol.file.allow=always', '-c', 'commit.gpgsign=false', ...args],
    { cwd }
  );
  return stdout.trim();
}

async function configure(cwd: string) {
  await git(cwd, 'config', 'user.name', 'Test');
  await git(cwd, 'config', 'user.email', 'test@example.invalid');
}

async function commitFile(cwd: string, name: string, content = name) {
  await writeFile(path.join(cwd, name), content);
  await git(cwd, 'add', name);
  await git(cwd, 'commit', '-m', `Add ${name}`);
}

/** A clone whose `main` is pushed to a bare origin. */
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ff-unsaved-work-'));
  origin = path.join(root, 'origin.git');
  work = path.join(root, 'work');
  await git(root, 'init', '--bare', '--initial-branch=main', origin);
  await git(root, 'clone', origin, work);
  await configure(work);
  await git(work, 'checkout', '-b', 'main');
  await commitFile(work, 'base.txt');
  await git(work, 'push', '-u', 'origin', 'main');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('gitOpsService.getUnsavedWork against a real repository', () => {
  it('reports a clean, fully pushed worktree as having no unsaved work', async () => {
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toEqual({
      hasUncommitted: false,
      hasUnpushedCommits: false,
    });
  });

  it('reports an untracked file as uncommitted', async () => {
    await writeFile(path.join(work, 'notes.txt'), 'draft');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUncommitted: true,
      hasUnpushedCommits: false,
    });
  });

  it('does not count an ignored file', async () => {
    await writeFile(path.join(work, '.gitignore'), '.env\n');
    await git(work, 'add', '.gitignore');
    await git(work, 'commit', '-m', 'Ignore env');
    await git(work, 'push');
    await writeFile(path.join(work, '.env'), 'SECRET=1');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUncommitted: false,
    });
  });

  it('reports a local commit that was never pushed', async () => {
    await commitFile(work, 'local.txt');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toEqual({
      hasUncommitted: false,
      hasUnpushedCommits: true,
    });
  });

  it('reports every commit as unpushed in a repository with no remote', async () => {
    const solo = path.join(root, 'solo');
    await git(root, 'init', '--initial-branch=main', solo);
    await configure(solo);
    await commitFile(solo, 'a.txt');
    await expect(gitOpsService.getUnsavedWork(solo)).resolves.toMatchObject({
      hasUnpushedCommits: true,
    });
  });

  it('handles a detached HEAD on a pushed commit and on a local one', async () => {
    await git(work, 'checkout', '--detach');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUnpushedCommits: false,
    });
    await commitFile(work, 'detached.txt');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUnpushedCommits: true,
    });
  });

  describe('a branch whose upstream was deleted and pruned', () => {
    let mergedHead: string;
    beforeEach(async () => {
      await git(work, 'checkout', '-b', 'feature');
      await commitFile(work, 'feature.txt');
      mergedHead = await git(work, 'rev-parse', 'HEAD');
      await git(work, 'push', '-u', 'origin', 'feature');
      await git(work, 'push', 'origin', '--delete', 'feature');
      await git(work, 'fetch', '--prune');
    });

    it('keeps it when no merged pull request records its head', async () => {
      await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
        hasUnpushedCommits: true,
      });
    });

    it('treats it as saved when a merged pull request recorded its head', async () => {
      await expect(gitOpsService.getUnsavedWork(work, [mergedHead])).resolves.toEqual({
        hasUncommitted: false,
        hasUnpushedCommits: false,
      });
    });

    it('treats commits behind the recorded head as saved', async () => {
      await commitFile(work, 'later.txt');
      const later = await git(work, 'rev-parse', 'HEAD');
      await expect(gitOpsService.getUnsavedWork(work, [later])).resolves.toMatchObject({
        hasUnpushedCommits: false,
      });
      await git(work, 'reset', '--hard', 'HEAD~1');
      await expect(gitOpsService.getUnsavedWork(work, [later])).resolves.toMatchObject({
        hasUnpushedCommits: false,
      });
    });

    it('still counts a commit made after the merged head', async () => {
      await commitFile(work, 'after-merge.txt');
      await expect(gitOpsService.getUnsavedWork(work, [mergedHead])).resolves.toMatchObject({
        hasUnpushedCommits: true,
      });
    });

    it('still blocks on uncommitted and untracked changes', async () => {
      await writeFile(path.join(work, 'scratch.txt'), 'draft');
      await expect(gitOpsService.getUnsavedWork(work, [mergedHead])).resolves.toMatchObject({
        hasUncommitted: true,
        hasUnpushedCommits: false,
      });
    });

    it('ignores a recorded head this repository does not have, and a malformed one', async () => {
      await expect(
        gitOpsService.getUnsavedWork(work, ['c'.repeat(40), 'not-a-sha'])
      ).resolves.toMatchObject({ hasUnpushedCommits: true });
    });
  });

  it('reports an edit inside a submodule as uncommitted', async () => {
    const lib = path.join(root, 'lib');
    await git(root, 'init', '--initial-branch=main', lib);
    await configure(lib);
    await commitFile(lib, 'lib.txt', 'one');
    await git(work, 'submodule', 'add', lib, 'vendor/lib');
    await git(work, 'commit', '-m', 'Add submodule');
    await git(work, 'push');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUncommitted: false,
    });
    await writeFile(path.join(work, 'vendor/lib/lib.txt'), 'edited');
    await expect(gitOpsService.getUnsavedWork(work)).resolves.toMatchObject({
      hasUncommitted: true,
    });
  });

  it('reports null when git cannot read the directory', async () => {
    const plain = path.join(root, 'plain');
    await mkdir(plain);
    await expect(gitOpsService.getUnsavedWork(plain)).resolves.toEqual({
      hasUncommitted: null,
      hasUnpushedCommits: null,
    });
  });
});
