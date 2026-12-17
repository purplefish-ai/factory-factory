import { join, resolve } from 'node:path';
import { acquireDataOwner } from '@/backend/lib/data-directory-lock';
import { expandEnvVars, getDefaultBaseDir } from '@/backend/lib/env';

interface ResolveDatabasePathOptions {
  databasePath?: string;
  env?: Record<string, string | undefined>;
}

export function getDefaultDatabasePath(): string {
  return join(getDefaultBaseDir(), 'data.db');
}

export function resolveDatabasePath({
  databasePath,
  env = process.env,
}: ResolveDatabasePathOptions = {}): string {
  const baseDir = getBaseDir(env);
  const expandedEnv = { ...env, BASE_DIR: baseDir };
  const configuredPath =
    databasePath ||
    (env.DATABASE_PATH ? expandEnvVars(env.DATABASE_PATH, expandedEnv) : undefined) ||
    join(baseDir, 'data.db');
  return resolve(configuredPath);
}

/** The data directory: `BASE_DIR` with variables expanded, else `~/factory-factory`. */
export function getBaseDir(env: Record<string, string | undefined> = process.env): string {
  return env.BASE_DIR ? expandEnvVars(env.BASE_DIR, env) : getDefaultBaseDir();
}

/** Resolve before switching the child's cwd to the installed package. */
export function acquireCliOwner(databasePath: string, handoff?: string) {
  const baseDir = getBaseDir();
  const root = process.env.WORKTREE_BASE_DIR?.trim();
  return acquireDataOwner(
    databasePath,
    root ? expandEnvVars(root, { ...process.env, BASE_DIR: baseDir }) : join(baseDir, 'worktrees'),
    handoff
  );
}
