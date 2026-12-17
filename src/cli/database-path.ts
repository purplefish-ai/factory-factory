import { join, resolve } from 'node:path';
import { acquireDataOwner, type DataOwner } from '@/backend/lib/data-directory-lock';
import {
  expandEnvVars,
  getBaseDir,
  getDefaultBaseDir,
  getWorktreeBaseDir,
} from '@/backend/lib/env';
import { buildFactoryRuntimeEnv } from '@/backend/lib/user-process-env';

export { getBaseDir };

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

/** Resolve before switching the child's cwd to the installed package. */
export function acquireCliOwner(databasePath: string, handoff?: string) {
  return acquireDataOwner(databasePath, getWorktreeBaseDir(), handoff);
}

export function withDataOwner(env: NodeJS.ProcessEnv, owner: DataOwner) {
  return buildFactoryRuntimeEnv(env, {
    WORKTREE_BASE_DIR: owner.worktreeRoot,
    FF_DATA_OWNER: owner.handoff(),
  });
}
