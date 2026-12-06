import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const prepare = z
  .object({ scripts: z.object({ prepare: z.string() }) })
  .parse(JSON.parse(readFileSync('package.json', 'utf8'))).scripts.prepare;
const hook = resolve('.husky/pre-commit');

// Git variables from a surrounding hook or worktree would redirect these repositories.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
);

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'ff git hooks '));
  directories.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: environment });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function hooksPath(cwd: string) {
  return spawnSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
    cwd,
    encoding: 'utf8',
    env: environment,
  }).stdout.trim();
}

function expectShim(worktree: string) {
  const shim = join(worktree, '.husky', '_', 'pre-commit');
  expect(statSync(shim).mode & 0o111).not.toBe(0);
  expect(readFileSync(join(worktree, '.husky', '_', '.gitignore'), 'utf8')).toBe('*\n');
}

function repository() {
  const root = temporaryDirectory();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  return root;
}

const installer = resolve('scripts/install-git-hooks.mjs');

function runPrepare(cwd: string) {
  // The package root is the working directory of a lifecycle script.
  return spawnSync(process.execPath, [installer], { cwd, encoding: 'utf8', env: environment });
}

describe('prepare', () => {
  it('runs the Node installer, which works under any script shell', () => {
    expect(prepare).toBe('node scripts/install-git-hooks.mjs');
  });

  it('points the checkout at the committed hooks without a hook manager', () => {
    const root = repository();
    expect(runPrepare(root).status).toBe(0);
    expect(hooksPath(root)).toBe('.husky/_');
    expectShim(root);
  });

  it('configures a linked worktree, whose .git is a file', () => {
    const root = repository();
    git(root, 'commit', '-q', '--allow-empty', '-m', 'initial');
    const worktree = join(temporaryDirectory(), 'linked');
    git(root, 'worktree', 'add', '-q', worktree);
    expect(runPrepare(worktree).status).toBe(0);
    // Worktrees share the setting husky used, which older branches still rely on; each
    // worktree's ignored shim runs its own checked-out hook.
    expect(hooksPath(root)).toBe('.husky/_');
    expect(hooksPath(worktree)).toBe('.husky/_');
    expectShim(worktree);
  });

  it.each([
    ['has no .git', false],
    ['has a .git that is not a repository', true],
  ])('leaves an enclosing repository alone when the package %s', (_, invalidGit) => {
    const outer = repository();
    const archive = join(outer, 'source-archive');
    mkdirSync(archive);
    if (invalidGit) {
      mkdirSync(join(archive, '.git'));
    }
    expect(runPrepare(archive).status).toBe(0);
    expect(hooksPath(outer)).toBe('');
  });

  it('lets a commit through when the checked-out branch has no hook', () => {
    const root = repository();
    expect(runPrepare(root).status).toBe(0);
    expectShim(root);
    writeFileSync(join(root, 'file.txt'), 'content\n');
    git(root, 'add', 'file.txt');
    git(root, 'commit', '-q', '-m', 'no hook');
  });
});

describe('pre-commit hook', () => {
  it('is committed executable with a shell interpreter', () => {
    expect(git(process.cwd(), 'ls-files', '--stage', '--', '.husky/pre-commit')).toMatch(
      /^100755 /
    );
    expect(readFileSync(hook, 'utf8').split('\n')[0]).toBe('#!/bin/sh');
  });

  // Older branches commit the hook without the executable bit.
  it.each([
    ['an executable', 0o755],
    ['a non-executable', 0o644],
  ])('runs %s hook on commit and stops at the first failing check', (_, mode) => {
    const root = repository();
    mkdirSync(join(root, '.husky'));
    copyFileSync(hook, join(root, '.husky', 'pre-commit'));
    chmodSync(join(root, '.husky', 'pre-commit'), mode);
    expect(runPrepare(root).status).toBe(0);
    // Stand-in pnpm and node log each command; `pnpm run typecheck` fails.
    const bin = temporaryDirectory();
    const log = join(bin, 'calls.log');
    const standIn = (name: string, failure: string) =>
      writeFileSync(
        join(bin, name),
        `#!/bin/sh\necho "${name} $*" >> '${log}'\n[ "$*" = '${failure}' ] && exit 3\nexit 0\n`,
        { mode: 0o755 }
      );
    standIn('pnpm', 'run typecheck');
    standIn('node', '');
    writeFileSync(join(root, 'file.txt'), 'content\n');
    git(root, 'add', 'file.txt');
    const commit = spawnSync('git', ['commit', '-q', '-m', 'blocked'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...environment, PATH: `${bin}:${environment.PATH}` },
    });
    expect(commit.status).not.toBe(0);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      'pnpm exec lint-staged',
      'pnpm run typecheck',
    ]);
    const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      env: environment,
    });
    expect(head.status).not.toBe(0);
  });
});
