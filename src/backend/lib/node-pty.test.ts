import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const chmodFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    chmodSync: (...args: Parameters<typeof fs.chmodSync>) => {
      if (chmodFailure.error) {
        throw chmodFailure.error;
      }
      fs.chmodSync(...args);
    },
  };
});

import { ensureSpawnHelperExecutable, loadNodePty } from './node-pty';

const temporaryDirectories: string[] = [];

afterEach(() => {
  chmodFailure.error = undefined;
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function mode(path: string) {
  return statSync(path).mode & 0o777;
}

/** A node-pty package whose darwin-arm64 helper has the registry's 0644 mode. */
function createPackage() {
  const directory = mkdtempSync(join(tmpdir(), 'node pty with spaces '));
  temporaryDirectories.push(directory);
  const packageRoot = realpathSync(directory);
  const helper = join(packageRoot, 'prebuilds', 'darwin-arm64', 'spawn-helper');
  mkdirSync(join(helper, '..'), { recursive: true });
  writeFileSync(helper, 'fixture helper');
  chmodSync(helper, 0o644);
  return { packageRoot, helper };
}

describe.skipIf(process.platform === 'win32')('ensureSpawnHelperExecutable', () => {
  it('makes the registry helper executable', () => {
    const { packageRoot, helper } = createPackage();
    ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64');
    expect(mode(helper)).toBe(0o755);
  });

  it('leaves an executable helper unchanged, so read-only installs keep working', () => {
    const { packageRoot, helper } = createPackage();
    chmodSync(helper, 0o711);
    chmodFailure.error = Object.assign(new Error('read-only'), { code: 'EROFS' });
    ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64');
    expect(mode(helper)).toBe(0o711);
  });

  it('explains how to repair a helper it cannot change', () => {
    const { packageRoot, helper } = createPackage();
    chmodFailure.error = Object.assign(new Error('read-only'), { code: 'EROFS' });
    expect(() => ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64')).toThrow(
      `spawn-helper is not executable and could not be made executable (EROFS), so terminals cannot start. Run "chmod 755 '${helper}'"`
    );
    expect(mode(helper)).toBe(0o644);
  });

  it('quotes a helper path containing a single quote in the repair command', () => {
    const directory = mkdtempSync(join(tmpdir(), "node-pty-o'quote-"));
    temporaryDirectories.push(directory);
    const packageRoot = realpathSync(directory);
    const helper = join(packageRoot, 'prebuilds', 'darwin-arm64', 'spawn-helper');
    mkdirSync(join(helper, '..'), { recursive: true });
    writeFileSync(helper, 'fixture helper');
    chmodSync(helper, 0o644);
    chmodFailure.error = Object.assign(new Error('not permitted'), { code: 'EPERM' });
    // POSIX single-quoted: the quote closes, is escaped, and reopens.
    expect(() => ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64')).toThrow(
      /Run "chmod 755 '[^']*node-pty-o'\\''quote-[^']*\/prebuilds\/darwin-arm64\/spawn-helper'"/
    );
  });

  it('only repairs the current platform helper', () => {
    const { packageRoot, helper } = createPackage();
    ensureSpawnHelperExecutable(packageRoot, 'darwin', 'x64');
    ensureSpawnHelperExecutable(packageRoot, 'linux', 'arm64');
    ensureSpawnHelperExecutable(packageRoot, 'win32', 'arm64');
    expect(mode(helper)).toBe(0o644);
  });

  it('does nothing when the platform has no prebuilt helper', () => {
    const { packageRoot } = createPackage();
    expect(() => ensureSpawnHelperExecutable(packageRoot, 'linux', 'x64')).not.toThrow();
  });

  it('does not chmod a helper symlink outside the dependency', () => {
    const { packageRoot, helper } = createPackage();
    const outsideDirectory = mkdtempSync(join(tmpdir(), 'node-pty-outside-'));
    temporaryDirectories.push(outsideDirectory);
    const outside = join(outsideDirectory, 'unrelated-file');
    writeFileSync(outside, 'unrelated');
    chmodSync(outside, 0o600);
    rmSync(helper);
    symlinkSync(outside, helper);
    ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64');
    expect(mode(outside)).toBe(0o600);
  });

  it('does not chmod through a platform directory symlink outside the dependency', () => {
    const { packageRoot } = createPackage();
    const outside = mkdtempSync(join(tmpdir(), 'node-pty-outside-'));
    temporaryDirectories.push(outside);
    const helper = join(outside, 'spawn-helper');
    writeFileSync(helper, 'unrelated helper');
    chmodSync(helper, 0o600);
    rmSync(join(packageRoot, 'prebuilds', 'darwin-arm64'), { recursive: true });
    symlinkSync(outside, join(packageRoot, 'prebuilds', 'darwin-arm64'), 'dir');
    ensureSpawnHelperExecutable(packageRoot, 'darwin', 'arm64');
    expect(mode(helper)).toBe(0o600);
  });
});

describe('loadNodePty', () => {
  it('loads node-pty once', () => {
    const nodePty = loadNodePty();
    expect(typeof nodePty.spawn).toBe('function');
    expect(loadNodePty()).toBe(nodePty);
  });
});
