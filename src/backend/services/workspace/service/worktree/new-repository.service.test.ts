import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const projectRoot = vi.hoisted(() => ({ value: null as string | null }));

vi.mock('@/backend/services/config.service', () => ({
  configService: { getProjectRoot: () => projectRoot.value },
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
      'That folder already has files. Use Local Path to add it as a project.'
    );
    expect(readdirSync(target)).toEqual(['a.txt']);
  });

  it('refuses an existing repository', async () => {
    const target = path.join(parent, 'existing');
    mkdirSync(target, { recursive: true });
    git(target, 'init');

    await expect(newRepositoryService.create(parent, 'existing')).rejects.toThrow(
      'already has files'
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
