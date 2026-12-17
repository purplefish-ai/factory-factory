import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireCliOwner, getDefaultDatabasePath, resolveDatabasePath } from './database-path';

describe('resolveDatabasePath', () => {
  let originalCwd: string;
  let tempDir: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = mkdtempSync(join(tmpdir(), 'ff-db-path-'));
    process.chdir(tempDir);
    tempDir = process.cwd();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.chdir(originalCwd);
    rmSync(tempDir, { force: true, recursive: true });
  });

  it.each([
    [undefined, 'worktrees'],
    ['   ', 'worktrees'],
    ['   $BASE_DIR/custom-trees  ', 'custom-trees'],
  ])('locks the normalized worktree directory for WORKTREE_BASE_DIR=%s', async (root, name) => {
    vi.stubEnv('BASE_DIR', `  ${tempDir}/base  `);
    vi.stubEnv('WORKTREE_BASE_DIR', root);
    const owner = await acquireCliOwner(join(tempDir, 'test.db'));
    try {
      expect(owner.worktreeRoot).toBe(join(tempDir, 'base', name));
      expect(resolveDatabasePath({ env: { BASE_DIR: process.env.BASE_DIR } })).toBe(
        join(tempDir, 'base', 'data.db')
      );
    } finally {
      await owner.release();
    }
  });

  it('resolves a relative option path against the current working directory', () => {
    expect(resolveDatabasePath({ databasePath: 'data.db', env: {} })).toBe(
      join(tempDir, 'data.db')
    );
  });

  it('resolves a relative DATABASE_PATH against the current working directory', () => {
    expect(resolveDatabasePath({ env: { DATABASE_PATH: 'nested/data.db' } })).toBe(
      join(tempDir, 'nested', 'data.db')
    );
  });

  it('falls back to BASE_DIR when DATABASE_PATH is unset', () => {
    const baseDir = join(tempDir, 'configured-base');

    expect(resolveDatabasePath({ env: { BASE_DIR: baseDir } })).toBe(join(baseDir, 'data.db'));
  });

  it('expands environment variables in BASE_DIR fallback', () => {
    expect(resolveDatabasePath({ env: { BASE_DIR: '$HOME/factory', HOME: tempDir } })).toBe(
      join(tempDir, 'factory', 'data.db')
    );
  });

  it('expands BASE_DIR before DATABASE_PATH', () => {
    const env = {
      USER: 'testuser',
      BASE_DIR: '/Users/$USER/factory-factory',
      DATABASE_PATH: '$BASE_DIR/data.db',
    };

    expect(resolveDatabasePath({ env })).toBe('/Users/testuser/factory-factory/data.db');
    expect(env.BASE_DIR).toBe('/Users/$USER/factory-factory');
    expect(env.DATABASE_PATH).toBe('$BASE_DIR/data.db');
  });

  it('prefers the explicit option path over DATABASE_PATH', () => {
    expect(
      resolveDatabasePath({
        databasePath: 'option.db',
        env: { DATABASE_PATH: 'env.db' },
      })
    ).toBe(join(tempDir, 'option.db'));
  });

  it('prefers DATABASE_PATH over BASE_DIR', () => {
    expect(
      resolveDatabasePath({
        env: { BASE_DIR: join(tempDir, 'base'), DATABASE_PATH: 'env.db' },
      })
    ).toBe(join(tempDir, 'env.db'));
  });

  it('preserves absolute configured paths', () => {
    const absolutePath = join(tempDir, 'absolute.db');

    expect(resolveDatabasePath({ databasePath: absolutePath, env: {} })).toBe(absolutePath);
  });

  it('falls back to the default database path when no path is configured', () => {
    expect(resolveDatabasePath({ env: {} })).toBe(resolve(getDefaultDatabasePath()));
  });
});
