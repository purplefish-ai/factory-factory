import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

// The repository's own value: this worktree's setting, else the shared one. Global
// configuration is ignored.
function hooksPath(cwd: string) {
  const read = (scope: string) =>
    spawnSync('git', ['config', scope, '--get', 'core.hooksPath'], {
      cwd,
      encoding: 'utf8',
      env: environment,
    }).stdout.trim();
  return read('--worktree') || read('--local');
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
    expect(hooksPath(root)).toBe('.husky');
  });

  it('configures a linked worktree, whose .git is a file', () => {
    const root = repository();
    git(root, 'commit', '-q', '--allow-empty', '-m', 'initial');
    const worktree = join(temporaryDirectory(), 'linked');
    git(root, 'worktree', 'add', '-q', worktree);
    expect(runPrepare(worktree).status).toBe(0);
    expect(hooksPath(worktree)).toBe('.husky');
    expect(hooksPath(root)).toBe('');
  });

  it('leaves other worktrees on the shared setting that older branches rely on', () => {
    const root = repository();
    git(root, 'commit', '-q', '--allow-empty', '-m', 'initial');
    // husky stored this in the shared configuration, and older checkouts still use it.
    git(root, 'config', 'core.hooksPath', '.husky/_');
    const worktree = join(temporaryDirectory(), 'linked');
    git(root, 'worktree', 'add', '-q', worktree);
    expect(runPrepare(worktree).status).toBe(0);
    expect(hooksPath(worktree)).toBe('.husky');
    expect(hooksPath(root)).toBe('.husky/_');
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
});

describe('pre-commit hook', () => {
  it('is committed executable with a shell interpreter', () => {
    expect(git(process.cwd(), 'ls-files', '--stage', '--', '.husky/pre-commit')).toMatch(
      /^100755 /
    );
    expect(readFileSync(hook, 'utf8').split('\n')[0]).toBe('#!/bin/sh');
  });

  it('runs on commit and stops at the first failing check', () => {
    const root = repository();
    mkdirSync(join(root, '.husky'));
    copyFileSync(hook, join(root, '.husky', 'pre-commit'));
    chmodSync(join(root, '.husky', 'pre-commit'), 0o755);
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
