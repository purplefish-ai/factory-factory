/**
 * Variables Factory Factory's launchers (`ff serve` and `ff proxy`/
 * `ff tailscale`) set to configure its own backend. They describe the Factory
 * Factory server, not the user's project. Launchers set them only through
 * `buildFactoryRuntimeEnv`, whose type accepts no other key.
 */
export const FACTORY_RUNTIME_ENV_KEYS = [
  // NODE_ENV=production makes npm/yarn omit devDependencies and runs dev
  // servers in production mode.
  'NODE_ENV',
  'DATABASE_PATH',
  'FF_DATA_OWNER',
  'WORKTREE_BASE_DIR',
  'MIGRATIONS_PATH',
  'BACKEND_HOST',
  'BACKEND_PORT',
  'FRONTEND_PORT',
  'FRONTEND_STATIC_PATH',
  'WS_LOGS_PATH',
  'CORS_ALLOWED_ORIGINS',
  'DISABLE_CORS_CHECKS',
  'TRUST_PROXY_HEADERS',
  'FF_A2UI_SPIKE',
  'FF_RUN_SCRIPT_PROXY_ENABLED',
  'FF_EMIT_BACKEND_PORT',
  'FF_TAILSCALE_ORIGIN',
  'FF_TAILSCALE_HTTPS_PORT',
] as const;

/**
 * The variables a launcher sets for the backend. A key missing from
 * `FACTORY_RUNTIME_ENV_KEYS` is a type error: add it there, so user processes
 * omit it.
 */
export type FactoryRuntimeEnv = {
  [Key in (typeof FACTORY_RUNTIME_ENV_KEYS)[number]]?: string;
};

/** The backend's environment: `baseEnv` with the launcher's variables on top. */
export function buildFactoryRuntimeEnv(
  baseEnv: NodeJS.ProcessEnv,
  launcherEnv: FactoryRuntimeEnv
): NodeJS.ProcessEnv {
  return { ...baseEnv, ...launcherEnv };
}

/**
 * Environment for processes that run the user's own commands (terminals and
 * setup/run/postRun/cleanup scripts): the backend's environment without the
 * variables its launcher set for Factory Factory itself. Agent sessions use
 * getChildProcessEnv, which strips the ownership variables but keeps DATABASE_PATH.
 */
export function buildUserProcessEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  for (const key of FACTORY_RUNTIME_ENV_KEYS) {
    delete env[key];
  }
  return env;
}
