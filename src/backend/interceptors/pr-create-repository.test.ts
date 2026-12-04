import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolvePRCreateRepository } from './pr-create-repository';
import type { ShellPRCreateIntent } from './shell-pr-result';

const repo = { owner: 'example', repo: 'app' };
const origin = 'https://github.com/example/app.git';
let root: string;
let parent: string;
let child: string;

function git(cwd: string, ...args: string[]) {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });
}

function resolve(
  directory: string | null,
  changes: Partial<ShellPRCreateIntent> = {},
  override = false
) {
  return resolvePRCreateRepository(
    {
      headBranch: 'user/feature',
      baseBranch: 'main',
      repo: null,
      directory,
      editedBodyFile: null,
      ...changes,
    },
    parent,
    { homeDirectory: root, hasRepositoryContextOverride: override },
    new AbortController().signal
  );
}

describe('PR create repository', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ff-pr-repository-'));
    parent = join(root, 'parent');
    child = join(root, 'child checkout');
    await mkdir(parent);
    git(parent, 'init', '-b', 'main');
    git(
      parent,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'init'
    );
    git(parent, 'remote', 'add', 'origin', origin);
    git(parent, 'worktree', 'add', '-b', 'user/feature', child);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('finds the sole origin from the parent and a sibling worktree', async () => {
    await expect(resolve(parent)).resolves.toEqual(repo);
    await expect(resolve('~/child checkout')).resolves.toEqual(repo);
  });

  it('declines unrelated and missing checkouts', async () => {
    const other = join(root, 'other');
    await mkdir(other);
    git(other, 'init');
    git(other, 'remote', 'add', 'origin', origin);
    await expect(resolve(other)).resolves.toBeNull();
    await expect(resolve(join(root, 'missing'))).resolves.toBeNull();
  });

  it('declines ambiguous or unsupported remote configuration', async () => {
    git(parent, 'remote', 'add', 'upstream', 'https://github.com/example/fork.git');
    await expect(resolve(child)).resolves.toBeNull();
    git(parent, 'remote', 'remove', 'upstream');
    git(parent, 'config', 'remote.origin.gh-resolved', 'github.com/example/fork');
    await expect(resolve(child)).resolves.toBeNull();
    git(parent, 'config', '--unset', 'remote.origin.gh-resolved');
    git(parent, 'remote', 'set-url', 'origin', 'https://github.enterprise/example/app.git');
    await expect(resolve(child)).resolves.toBeNull();
  });

  it('declines launch overrides and accepts a literal repo without a local checkout', async () => {
    await expect(resolve(child, {}, true)).resolves.toBeNull();
    await expect(resolve(null, { repo })).resolves.toEqual(repo);
  });

  it('requires the edited body file and its directory to be regular checkout paths', async () => {
    await mkdir(join(child, '.tmp'));
    await writeFile(join(child, '.tmp', 'body.md'), 'body');
    await symlink('body.md', join(child, '.tmp', 'link.md'));
    await expect(resolve(child, { editedBodyFile: '.tmp/body.md' })).resolves.toEqual(repo);
    await expect(resolve(child, { editedBodyFile: '.tmp/link.md' })).resolves.toBeNull();
  });
});
