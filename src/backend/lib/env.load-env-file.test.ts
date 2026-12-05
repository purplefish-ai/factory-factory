import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadEnvFile } from './env';

const KEYS = ['FF_ENV_FILE_A', 'FF_ENV_FILE_B', 'FF_ENV_FILE_EMPTY', 'FF_ENV_FILE_SOURCE'];

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ff-env-file-'));
  vi.spyOn(process, 'cwd').mockReturnValue(directory);
  // Unset everything the loader reads or writes; unstubAllEnvs restores it.
  for (const key of [...KEYS, 'DOTENV_PATH', 'DOTENV_CONFIG_PATH']) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function writeEnv(path: string, source: string): void {
  writeFileSync(
    path,
    `FF_ENV_FILE_A=from-file\nFF_ENV_FILE_B=from-file\nFF_ENV_FILE_EMPTY=from-file\nFF_ENV_FILE_SOURCE=${source}\n`
  );
}

describe('loadEnvFile', () => {
  it('loads .env from the working directory without overriding set variables', () => {
    writeEnv(join(directory, '.env'), 'cwd');
    vi.stubEnv('FF_ENV_FILE_A', 'from-environment');
    vi.stubEnv('FF_ENV_FILE_EMPTY', '');

    loadEnvFile();

    expect(process.env.FF_ENV_FILE_A).toBe('from-environment');
    expect(process.env.FF_ENV_FILE_B).toBe('from-file');
    expect(process.env.FF_ENV_FILE_EMPTY).toBe('');
    expect(process.env.FF_ENV_FILE_SOURCE).toBe('cwd');
  });

  it('has no override switch: dotenv override settings are ignored', () => {
    writeEnv(join(directory, '.env'), 'cwd');
    vi.stubEnv('FF_ENV_FILE_A', 'from-environment');
    vi.stubEnv('DOTENV_OVERRIDE', 'true');
    vi.stubEnv('DOTENV_CONFIG_OVERRIDE', 'true');

    loadEnvFile();

    expect(process.env.FF_ENV_FILE_A).toBe('from-environment');
  });

  it('reads DOTENV_PATH, then DOTENV_CONFIG_PATH, instead of the working directory', () => {
    writeEnv(join(directory, '.env'), 'cwd');
    writeEnv(join(directory, 'primary.env'), 'primary');
    writeEnv(join(directory, 'legacy.env'), 'legacy');
    vi.stubEnv('DOTENV_CONFIG_PATH', join(directory, 'legacy.env'));

    loadEnvFile();
    expect(process.env.FF_ENV_FILE_SOURCE).toBe('legacy');

    vi.stubEnv('FF_ENV_FILE_SOURCE', undefined);
    vi.stubEnv('DOTENV_PATH', join(directory, 'primary.env'));
    loadEnvFile();
    expect(process.env.FF_ENV_FILE_SOURCE).toBe('primary');
  });

  it('expands a leading ~ in DOTENV_PATH to the home directory', () => {
    mkdirSync(join(directory, 'home'));
    writeEnv(join(directory, 'home', 'custom.env'), 'home');
    vi.stubEnv('HOME', join(directory, 'home'));
    vi.stubEnv('DOTENV_PATH', '~/custom.env');

    loadEnvFile();

    expect(process.env.FF_ENV_FILE_SOURCE).toBe('home');
  });

  it('ignores a missing file', () => {
    expect(() => loadEnvFile()).not.toThrow();
    vi.stubEnv('DOTENV_PATH', join(directory, 'missing.env'));
    expect(() => loadEnvFile()).not.toThrow();
    expect(process.env.FF_ENV_FILE_SOURCE).toBeUndefined();
  });

  it('rethrows the error Node raises for a .env that is a directory', () => {
    mkdirSync(join(directory, '.env'));

    // Node 24 and 26 reject a directory with ERR_INVALID_ARG_TYPE, not EISDIR.
    expect(() => loadEnvFile()).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
  });

  // Root can read a mode-000 file, and Windows has no POSIX modes.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'ignores an unreadable file, which Node reports as ENOENT',
    () => {
      writeEnv(join(directory, '.env'), 'cwd');
      chmodSync(join(directory, '.env'), 0o000);

      expect(() => loadEnvFile()).not.toThrow();
      expect(process.env.FF_ENV_FILE_SOURCE).toBeUndefined();
    }
  );
});
