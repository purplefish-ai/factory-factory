/**
 * Loads node-pty for every terminal spawn, independent of install scripts.
 *
 * node-pty 1.1.0's registry archive ships its macOS `spawn-helper` prebuilds
 * with mode 0644, and node-pty cannot start a PTY through a helper it cannot
 * execute. npm 12 blocks dependency install scripts by default (npm 11 with
 * `--ignore-scripts` does the same), so no install hook can be relied on to
 * fix the mode. The first load repairs it instead.
 */

import { accessSync, chmodSync, constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { toError } from '@/backend/lib/error-utils';

type NodePty = typeof import('node-pty');

const require = createRequire(import.meta.url);
let loaded: NodePty | undefined;

/** node-pty, with the current platform's spawn helper made executable once. */
export function loadNodePty(): NodePty {
  if (loaded) {
    return loaded;
  }
  let nodePty: NodePty;
  try {
    nodePty = require('node-pty') as NodePty;
  } catch (error) {
    throw new Error(
      `node-pty could not load its native module, so terminals cannot start: ${toError(error).message}. ${loadFailureHint()}`,
      { cause: error }
    );
  }
  ensureSpawnHelperExecutable(
    realpathSync(dirname(require.resolve('node-pty/package.json'))),
    process.platform,
    process.arch
  );
  loaded = nodePty;
  return nodePty;
}

/** Linux has no node-pty 1.1.0 prebuild: node-pty's install script compiles one. */
function loadFailureHint(): string {
  const reinstall = 'Reinstall Factory Factory to restore node-pty.';
  const platform = `${process.platform}-${process.arch}`;
  let packageRoot: string;
  try {
    packageRoot = dirname(require.resolve('node-pty/package.json'));
  } catch {
    return reinstall;
  }
  return existsSync(join(packageRoot, 'prebuilds', platform))
    ? reinstall
    : `node-pty has no ${platform} prebuild, so its install script compiles the module, and npm 12 skips that script unless allowed: reinstall with "--allow-scripts=node-pty".`;
}

/**
 * Makes `prebuilds/<platform>-<arch>/spawn-helper` inside the real node-pty
 * package directory executable. Other platforms' helpers, symlinks and paths
 * that resolve outside the package are left alone. A helper that is already
 * executable is not touched, so read-only installs work once it is.
 */
export function ensureSpawnHelperExecutable(
  packageRoot: string,
  platform: NodeJS.Platform,
  arch: string
): void {
  if (platform === 'win32') {
    return;
  }
  const helper = join(packageRoot, 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
  try {
    if (!lstatSync(helper).isFile()) {
      return;
    }
  } catch (error) {
    if (isMissing(error)) {
      // No prebuild for this platform: node-pty built its own helper from source.
      return;
    }
    throw error;
  }
  const location = relative(packageRoot, realpathSync(helper));
  if (location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
    return;
  }
  try {
    accessSync(helper, constants.X_OK);
    return;
  } catch {
    // Not executable by this process yet.
  }
  try {
    chmodSync(helper, 0o755);
  } catch (error) {
    const reason = errorCode(error) ?? toError(error).message;
    throw new Error(
      `node-pty's spawn-helper is not executable and could not be made executable (${reason}), so terminals cannot start. ` +
        `Run "chmod 755 '${helper.replaceAll("'", "'\\''")}'" as a user who can modify it, or reinstall Factory Factory in a location you can write to.`,
      { cause: error }
    );
  }
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function isMissing(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}
