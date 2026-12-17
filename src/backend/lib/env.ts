/**
 * Environment Variable Utilities
 *
 * Shared utilities for environment variable expansion and database path resolution.
 * Used by both runtime code (db.ts) and Prisma configuration (prisma.config.ts).
 */

import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

/**
 * Load `.env` from the working directory into `process.env`, as `dotenv` did
 * before Node's `process.loadEnvFile` replaced it. `DOTENV_PATH` (or the older
 * `DOTENV_CONFIG_PATH`) names another file; a leading `~` is the home
 * directory. As with dotenv, a set but empty `DOTENV_PATH` means the default
 * file. A variable that is already set, even to an empty string, keeps its
 * value: there is no override switch, so the launchers' explicit settings
 * always win. A missing file is not an error, including a configured one, as
 * with dotenv; Node also reports an unreadable file as missing (`ENOENT`). Any
 * other failure throws.
 */
export function loadEnvFile(): void {
  const configured = process.env.DOTENV_PATH ?? process.env.DOTENV_CONFIG_PATH;
  let path = resolve(process.cwd(), '.env');
  if (configured) {
    path = configured.startsWith('~') ? join(homedir(), configured.slice(1)) : configured;
  }
  try {
    process.loadEnvFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

/**
 * Get default base directory
 */
export function getDefaultBaseDir(): string {
  return join(homedir(), 'factory-factory');
}

/**
 * Expand environment variables in a string.
 * Handles $VAR and ${VAR} syntax.
 *
 * @example
 * expandEnvVars('$HOME/data') // '/Users/john/data'
 * expandEnvVars('${USER}') // 'john'
 */
export function expandEnvVars(
  value: string,
  env: Record<string, string | undefined> = process.env
): string {
  return value.replace(/\$\{([A-Z_][A-Z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*)/gi, (match, braced, bare) => {
    const varName = braced || bare;
    const envValue = env[varName];
    if (envValue !== undefined) {
      return envValue;
    }

    if (varName.toUpperCase() === 'USER') {
      return basename(homedir()) || 'user';
    }

    return match;
  });
}

export function getBaseDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.BASE_DIR?.trim();
  return base ? expandEnvVars(base, env) : getDefaultBaseDir();
}

/** The CLI must claim exactly the root that the backend will use. */
export function getWorktreeBaseDir(env: NodeJS.ProcessEnv = process.env): string {
  const baseDir = getBaseDir(env);
  const root = env.WORKTREE_BASE_DIR?.trim();
  return root ? expandEnvVars(root, { ...env, BASE_DIR: baseDir }) : join(baseDir, 'worktrees');
}

/**
 * Get the database file path based on environment.
 *
 * Priority:
 * 1. DATABASE_PATH environment variable (explicit override)
 * 2. Default: ~/factory-factory/data.db (development default)
 */
export function getDatabasePath(): string {
  // Default development path - expand any env vars in BASE_DIR (e.g., $USER)
  const baseDir = getBaseDir();
  const expandedEnv = { ...process.env, BASE_DIR: baseDir };

  if (process.env.DATABASE_PATH) {
    return expandEnvVars(process.env.DATABASE_PATH, expandedEnv);
  }

  return join(baseDir, 'data.db');
}

/**
 * Get the database URL for Prisma (with file: prefix).
 *
 * This returns a SQLite connection URL suitable for Prisma configuration.
 */
export function getDatabaseUrl(): string {
  return `file:${getDatabasePath()}`;
}

/** The data-owner credential is for this child alone, never user commands or adapters. */
export function consumeDataOwnerHandoff(): string | undefined {
  const token = process.env.FF_DATA_OWNER;
  delete process.env.FF_DATA_OWNER;
  return token || undefined;
}

/** Windows ownership checks run in both the CLI and the backend. */
export function windowsSystemRoot() {
  return process.env.SystemRoot;
}
