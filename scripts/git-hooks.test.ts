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
const hooks = ['pre-commit', 'pre-push'] as const;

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
  for (const hook of hooks) {
    const shim = join(worktree, '.husky', '_', hook);
    expect(statSync(shim).mode & 0o111, hook).not.toBe(0);
  }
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

// Installs the given committed hooks in a new repository, with stand-in `pnpm` and `node`
// that log each call and exit 3 when called with `failure`.
function hookedRepository(
  installed: readonly (typeof hooks)[number][],
  failure = '',
  mode = 0o755
) {
  const root = repository();
  mkdirSync(join(root, '.husky'));
  for (const hook of installed) {
    copyFileSync(resolve('.husky', hook), join(root, '.husky', hook));
    chmodSync(join(root, '.husky', hook), mode);
  }
  expect(runPrepare(root).status).toBe(0);
  const bin = temporaryDirectory();
  const log = join(bin, 'calls.log');
  writeFileSync(log, '');
  for (const name of ['pnpm', 'node']) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> '${log}'\n[ "$*" = '${failure}' ] && exit 3\nexit 0\n`,
      { mode: 0o755 }
    );
  }
  const run = (...args: string[]) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...environment, PATH: `${bin}:${environment.PATH}` },
    });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  return { root, run, calls };
}

describe.each(hooks)('%s hook', (hook) => {
  it('is committed executable with a shell interpreter', () => {
    expect(git(process.cwd(), 'ls-files', '--stage', '--', `.husky/${hook}`)).toMatch(/^100755 /);
    expect(readFileSync(resolve('.husky', hook), 'utf8').split('\n')[0]).toBe('#!/bin/sh');
  });
});

describe('pre-commit hook', () => {
  // Older branches commit the hook without the executable bit.
  it.each([
    ['an executable', 0o755],
    ['a non-executable', 0o644],
  ])('runs only lint-staged from %s hook, and a failure blocks the commit', (_, mode) => {
    const { root, run, calls } = hookedRepository(['pre-commit'], 'exec lint-staged', mode);
    writeFileSync(join(root, 'file.txt'), 'content\n');
    git(root, 'add', 'file.txt');
    expect(run('commit', '-q', '-m', 'blocked').status).not.toBe(0);
    expect(calls()).toEqual(['pnpm exec lint-staged']);
    const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: root,
      env: environment,
    });
    expect(head.status).not.toBe(0);
  });
});

describe('pre-push hook', () => {
  function pushable(failure = '') {
    const repo = hookedRepository(['pre-push'], failure);
    const remote = temporaryDirectory();
    git(remote, 'init', '-q', '--bare');
    git(repo.root, 'remote', 'add', 'origin', remote);
    // The hooks are untracked, so commit only a file: `pnpm check` must see a clean tree.
    writeFileSync(join(repo.root, '.gitignore'), '.husky/\n');
    git(repo.root, 'add', '.gitignore');
    git(repo.root, 'commit', '-q', '-m', 'initial');
    return { ...repo, remote };
  }

  it('runs pnpm check, and a failure blocks the push', () => {
    const { run, calls, remote } = pushable('check');
    const push = run('push', '-q', 'origin', 'main');
    expect(push.status).not.toBe(0);
    expect(calls()).toEqual(['pnpm check']);
    expect(push.stderr).not.toContain('pre-push:');
    expect(
      spawnSync('git', ['rev-parse', '--verify', 'main'], { cwd: remote, env: environment }).status
    ).not.toBe(0);
  });

  it('lets a passing push through', () => {
    const { run, calls, remote } = pushable();
    expect(run('push', '-q', 'origin', 'main').status).toBe(0);
    expect(calls()).toEqual(['pnpm check']);
    git(remote, 'rev-parse', '--verify', 'main');
  });

  it('warns that it checks the working tree when changes are uncommitted', () => {
    const { root, run, calls } = pushable();
    writeFileSync(join(root, 'uncommitted.txt'), 'content\n');
    const push = run('push', '-q', 'origin', 'main');
    expect(push.status).toBe(0);
    expect(push.stderr).toContain('pre-push: uncommitted changes');
    expect(calls()).toEqual(['pnpm check']);
  });

  it('warns that it checks the working tree when pushing a commit other than HEAD', () => {
    const { root, run } = pushable();
    git(root, 'branch', 'other');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'ahead');
    const push = run('push', '-q', 'origin', 'other');
    expect(push.status).toBe(0);
    expect(push.stderr).toContain('pre-push: pushing a commit other than HEAD');
  });

  it('runs nothing when the push only deletes a remote branch', () => {
    const { root, run, calls } = pushable();
    git(root, 'branch', 'other');
    // A bare remote refuses to delete its current branch, so delete another.
    expect(run('push', '-q', '--no-verify', 'origin', 'main', 'other').status).toBe(0);
    expect(calls()).toEqual([]);
    expect(run('push', '-q', 'origin', ':other').status).toBe(0);
    expect(calls()).toEqual([]);
  });
});
