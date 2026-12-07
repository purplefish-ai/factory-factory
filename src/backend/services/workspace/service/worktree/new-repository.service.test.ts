import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const projectRoot = vi.hoisted(() => ({ value: null as string | null }));

vi.mock('@/backend/services/config.service', () => ({
  configService: { getProjectRoot: () => projectRoot.value, getChildProcessEnv: () => process.env },
}));

import { createNewRepositoryService, FALLBACK_GIT_IDENTITY } from './new-repository.service';
import { inspectProjectRepository } from './project-repository-inspector';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

describe('newRepositoryService', () => {
  const newRepositoryService = createNewRepositoryService();
  let parent: string;
  let home: string;
  const ENV_KEYS = [
    'HOME',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL',
    'GIT_COMMITTER_NAME',
    'GIT_COMMITTER_EMAIL',
  ] as const;
  const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

  beforeEach(() => {
    // Real git in a scratch directory, with no ambient identity or config.
    const scratch = mkdtempSync(path.join(tmpdir(), 'ff-new-repo-'));
    parent = path.join(scratch, 'projects');
    home = path.join(scratch, 'home');
    mkdirSync(home);
    process.env.HOME = home;
    process.env.GIT_CONFIG_GLOBAL = path.join(home, '.gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    for (const key of ENV_KEYS.filter(
      (key) => key.startsWith('GIT_AUTHOR') || key.startsWith('GIT_COMMITTER')
    )) {
      delete process.env[key];
    }
    projectRoot.value = null;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
    rmSync(path.dirname(parent), { recursive: true, force: true });
  });

  it('creates a repository on main with one empty commit', async () => {
    const created = await newRepositoryService.create(parent, 'My App');

    expect(path.basename(created.path)).toBe('my-app');
    expect(git(created.path, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(git(created.path, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(created.path, 'ls-tree', '-r', 'HEAD')).toBe('');
    await expect(inspectProjectRepository(created.path)).resolves.toEqual({
      githubOwner: null,
      githubRepo: null,
      defaultBranch: 'main',
    });
  });

  it('uses the fallback author only when git has no identity, without writing config', async () => {
    const created = await newRepositoryService.create(parent, 'no-identity');

    expect(created.usedFallbackIdentity).toBe(true);
    expect(git(created.path, 'log', '-1', '--format=%an <%ae>')).toBe(
      `${FALLBACK_GIT_IDENTITY.name} <${FALLBACK_GIT_IDENTITY.email}>`
    );
    expect(existsSync(path.join(home, '.gitconfig'))).toBe(false);
    expect(readdirSync(path.join(created.path, '.git'))).not.toContain('config.worktree');
    expect(() => git(created.path, 'config', '--local', 'user.name')).toThrow();
  });

  it('keeps a configured identity', async () => {
    writeFileSync(
      path.join(home, '.gitconfig'),
      '[user]\n\tname = Ada\n\temail = ada@example.com\n'
    );

    const created = await newRepositoryService.create(parent, 'with-identity');

    expect(created.usedFallbackIdentity).toBe(false);
    expect(git(created.path, 'log', '-1', '--format=%an <%ae>')).toBe('Ada <ada@example.com>');
  });

  it('adopts an existing empty directory and leaves it when discarded', async () => {
    const target = path.join(parent, 'empty-one');
    mkdirSync(target, { recursive: true });

    const created = await newRepositoryService.create(parent, 'empty-one');
    await created.discard();

    expect(existsSync(target)).toBe(true);
    expect(readdirSync(target)).toEqual([]);
  });

  it('removes a directory it created when discarded', async () => {
    const created = await newRepositoryService.create(parent, 'gone');

    await created.discard();

    expect(existsSync(created.path)).toBe(false);
  });

  it('never deletes a file that appeared after creation', async () => {
    const created = await newRepositoryService.create(parent, 'keeps-files');
    writeFileSync(path.join(created.path, 'notes.txt'), 'mine');

    await created.discard();

    expect(readdirSync(created.path)).toEqual(['notes.txt']);
  });

  it('refuses a folder that already has files and does not touch it', async () => {
    const target = path.join(parent, 'busy');
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, 'a.txt'), 'a');

    await expect(newRepositoryService.create(parent, 'busy')).rejects.toThrow(
      'That folder already has files. Choose another name or parent directory.'
    );
    expect(readdirSync(target)).toEqual(['a.txt']);
  });

  it('names the actual conflict: files versus a repository', async () => {
    const files = path.join(parent, 'has-files');
    mkdirSync(files, { recursive: true });
    writeFileSync(path.join(files, 'a.txt'), 'a');
    const repo = path.join(parent, 'is-repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init');

    await expect(newRepositoryService.create(parent, 'has-files')).rejects.toThrow(
      'That folder already has files. Choose another name or parent directory.'
    );
    await expect(newRepositoryService.create(parent, 'is-repo')).rejects.toThrow(
      'That folder is already a git repository. Use Local Path to add it as a project.'
    );
  });

  it('refuses a symbolic link as the destination and leaves its target alone', async () => {
    const target = path.join(path.dirname(parent), 'elsewhere');
    mkdirSync(target);
    mkdirSync(parent, { recursive: true });
    symlinkSync(target, path.join(parent, 'linked'));

    await expect(newRepositoryService.create(parent, 'linked')).rejects.toThrow('symbolic link');
    await expect(newRepositoryService.inspectDestination(parent, 'linked')).rejects.toThrow(
      'symbolic link'
    );
    expect(readdirSync(target)).toEqual([]);
  });

  it('does not reinitialize or remove a repository that appeared after the check', async () => {
    const target = path.join(parent, 'raced');
    mkdirSync(target, { recursive: true });
    git(target, 'init', '-b', 'main');
    git(
      target,
      '-c',
      'user.name=Ada',
      '-c',
      'user.email=ada@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'mine'
    );
    // The check saw an empty folder; the repository arrived afterwards.
    vi.spyOn(newRepositoryService, 'inspectDestination').mockResolvedValue({
      path: target,
      dirName: 'raced',
      slug: 'raced',
      exists: true,
      isEmpty: true,
      isGitRepository: false,
    });

    await expect(newRepositoryService.create(parent, 'raced')).rejects.toThrow(
      'already a git repository'
    );

    expect(git(target, 'log', '-1', '--format=%s')).toBe('mine');
    expect(existsSync(target)).toBe(true);
  });

  it('refuses an existing repository', async () => {
    const target = path.join(parent, 'existing');
    mkdirSync(target, { recursive: true });
    git(target, 'init');

    await expect(newRepositoryService.create(parent, 'existing')).rejects.toThrow(
      'already a git repository'
    );
  });

  it('refuses a name with no letters or numbers', async () => {
    await expect(newRepositoryService.create(parent, '  !!! ')).rejects.toThrow(
      'Choose a name that includes letters or numbers.'
    );
  });

  it('refuses a destination outside FF_PROJECT_ROOT before writing', async () => {
    projectRoot.value = path.join(path.dirname(parent), 'allowed');
    mkdirSync(projectRoot.value);

    await expect(newRepositoryService.create(parent, 'outside')).rejects.toThrow(
      'outside the project root'
    );
    expect(existsSync(parent)).toBe(false);
  });

  it('creates one repository when the same name is submitted twice at once', async () => {
    const results = await Promise.allSettled([
      newRepositoryService.create(parent, 'twice'),
      newRepositoryService.create(parent, 'twice'),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  describe('pushFirstBranch', () => {
    const expected = { owner: 'octocat', repo: 'my-app' };
    const githubUrl = 'https://github.com/octocat/my-app.git';

    function bareRemote(name: string) {
      const remote = path.join(path.dirname(parent), `${name}.git`);
      execFileSync('git', ['init', '--bare', '-b', 'main', remote]);
      return remote;
    }

    /** Points `origin` at the GitHub URL, which `insteadOf` serves from a local remote. */
    function pointOriginAt(repoPath: string, remote: string, url = githubUrl) {
      git(repoPath, 'remote', 'add', 'origin', url);
      git(repoPath, 'config', `url.${remote}.insteadOf`, url);
    }

    const commitCount = (remote: string) =>
      execFileSync('git', ['-C', remote, 'rev-list', '--count', 'main'], {
        encoding: 'utf8',
      }).trim();

    it('pushes the first branch to an empty origin, the state a failed gh push leaves', async () => {
      const created = await newRepositoryService.create(parent, 'to-push');
      const remote = bareRemote('empty');
      pointOriginAt(created.path, remote);

      await newRepositoryService.pushFirstBranch(created.path, expected);

      expect(commitCount(remote)).toBe('1');
      expect(git(created.path, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
    });

    it('accepts the recorded repository in any letter case and over ssh', async () => {
      const created = await newRepositoryService.create(parent, 'ssh-origin');
      const remote = bareRemote('ssh');
      pointOriginAt(created.path, remote, 'git@github.com:OctoCat/My-App.git');

      await newRepositoryService.pushFirstBranch(created.path, expected);

      expect(commitCount(remote)).toBe('1');
    });

    it('refuses an origin that is not the recorded repository and pushes nothing', async () => {
      const created = await newRepositoryService.create(parent, 'wrong-origin');
      const remote = bareRemote('other');
      pointOriginAt(created.path, remote, 'https://github.com/someone/else.git');

      await expect(newRepositoryService.pushFirstBranch(created.path, expected)).rejects.toThrow(
        'origin is not octocat/my-app, so nothing was pushed.'
      );
      expect(
        execFileSync('git', ['-C', remote, 'branch', '--list'], { encoding: 'utf8' }).trim()
      ).toBe('');
    });

    it('refuses an origin that is not a GitHub URL', async () => {
      const created = await newRepositoryService.create(parent, 'local-origin');
      git(created.path, 'remote', 'add', 'origin', bareRemote('plain'));

      await expect(newRepositoryService.pushFirstBranch(created.path, expected)).rejects.toThrow(
        'nothing was pushed'
      );
    });

    it('refuses an origin that already has branches and pushes nothing', async () => {
      const created = await newRepositoryService.create(parent, 'busy-origin');
      const remote = bareRemote('busy');
      pointOriginAt(created.path, remote);
      git(created.path, 'push', 'origin', 'main');
      git(
        created.path,
        '-c',
        'user.name=Ada',
        '-c',
        'user.email=ada@example.com',
        'commit',
        '--allow-empty',
        '-m',
        'second'
      );

      await expect(newRepositoryService.pushFirstBranch(created.path, expected)).rejects.toThrow(
        'origin already has branches'
      );
      expect(commitCount(remote)).toBe('1');
    });

    it('reports an unreachable origin', async () => {
      const created = await newRepositoryService.create(parent, 'no-origin');
      pointOriginAt(created.path, path.join(path.dirname(parent), 'missing.git'));

      await expect(newRepositoryService.pushFirstBranch(created.path, expected)).rejects.toThrow(
        "Couldn't reach origin"
      );
    });
  });

  it('describes a destination without writing', async () => {
    await expect(newRepositoryService.inspectDestination(parent, 'Preview Me')).resolves.toEqual({
      path: path.join(parent, 'preview-me'),
      dirName: 'preview-me',
      slug: 'preview-me',
      exists: false,
      isEmpty: true,
      isGitRepository: false,
    });
    expect(existsSync(parent)).toBe(false);
  });
});
