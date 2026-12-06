import { z } from 'zod';

const LogLevelSchema = z.enum(['error', 'warn', 'info', 'debug']);
const NodeEnvSchema = z.enum(['development', 'production', 'test']);

function parseInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function parseBoolean(value: unknown): boolean | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return undefined;
}

function parseOneZeroBoolean(value: unknown): boolean | undefined {
  if (value === '1' || value === 1) {
    return true;
  }
  if (value === '0' || value === 0) {
    return false;
  }
  return undefined;
}

/** Accepts either convention: `true`/`false` or `1`/`0`. */
function parseSwitch(value: unknown): boolean | undefined {
  return parseBoolean(value) ?? parseOneZeroBoolean(value);
}

function toTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function toLowerString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

function toHttpUrl(value: unknown): string | undefined {
  const trimmed = toTrimmedString(value);
  if (!(trimmed && URL.canParse(trimmed))) {
    return undefined;
  }
  const url = new URL(trimmed);
  // Only a bare base URL: the package path is appended, and credentials stay out.
  const isBase = !(url.username || url.password || url.search || url.hash);
  return isBase && (url.protocol === 'http:' || url.protocol === 'https:')
    ? url.href.replace(/\/+$/, '')
    : undefined;
}

const PositiveIntEnvSchema = z.preprocess(parseInteger, z.number().int().positive());

export const LoggerEnvSchema = z.object({
  LOG_LEVEL: z.preprocess(toLowerString, LogLevelSchema).catch('info'),
  SERVICE_NAME: z.preprocess(toTrimmedString, z.string().min(1)).catch('factoryfactory'),
  NODE_ENV: z.preprocess(toLowerString, NodeEnvSchema).catch('development'),
  BASE_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  // Set by Vitest in its own process and workers, and inherited by children
  // they spawn, even when a test overrides NODE_ENV.
  VITEST: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
});

export const ConfigEnvSchema = z.object({
  LOG_LEVEL: z.preprocess(toLowerString, LogLevelSchema).catch('info'),
  SERVICE_NAME: z.preprocess(toTrimmedString, z.string().min(1)).catch('factoryfactory'),
  ACP_STARTUP_TIMEOUT_MS: PositiveIntEnvSchema.catch(30_000),
  ACP_SESSION_CREATION_TIMEOUT_MS: PositiveIntEnvSchema.catch(120_000),
  ACP_TRACE_LOGS_ENABLED: z.preprocess(parseBoolean, z.boolean()).optional().catch(undefined),
  ACP_TRACE_LOGS_PATH: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  WS_LOGS_ENABLED: z.preprocess(parseBoolean, z.boolean()).catch(false),
  WEB_CONCURRENCY: z
    .preprocess(parseInteger, z.number().int().nonnegative())
    .optional()
    .catch(undefined),
  FF_RUN_SCRIPT_PROXY_ENABLED: z.preprocess(parseOneZeroBoolean, z.boolean()).catch(false),
  FF_EMIT_BACKEND_PORT: z.preprocess(parseOneZeroBoolean, z.boolean()).catch(false),
  FF_ALLOW_MIGRATION_WITHOUT_BACKUP: z.preprocess(parseOneZeroBoolean, z.boolean()).catch(false),
  FF_UPDATE_CHECKS_ENABLED: z.preprocess(parseSwitch, z.boolean()).catch(true),
  FF_NPM_REGISTRY_URL: z.preprocess(toHttpUrl, z.string()).catch('https://registry.npmjs.org'),
  FF_TAILSCALE_ORIGIN: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  FF_TAILSCALE_HTTPS_PORT: PositiveIntEnvSchema.optional().catch(undefined),
  CODEX_HOME: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  CODEX_SESSIONS_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  CLAUDE_CONFIG_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  // Not trimmed: the ACP adapter reads the raw value, and both must start the same file.
  CLAUDE_CODE_EXECUTABLE: z.string().optional().catch(undefined),
  CLAUDE_RATE_LIMIT_PER_MINUTE: PositiveIntEnvSchema.catch(60),
  CLAUDE_RATE_LIMIT_PER_HOUR: PositiveIntEnvSchema.catch(1000),
  RATE_LIMIT_QUEUE_SIZE: PositiveIntEnvSchema.catch(100),
  RATE_LIMIT_QUEUE_TIMEOUT_MS: PositiveIntEnvSchema.catch(30_000),
  CORS_ALLOWED_ORIGINS: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TRUSTED_LOCAL_CIDRS: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TRUST_PROXY_HEADERS: z.preprocess(parseBoolean, z.boolean()).catch(false),
  DISABLE_CORS_CHECKS: z.preprocess(parseBoolean, z.boolean()).catch(false),
  BASE_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  WORKTREE_BASE_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  REPOS_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  FF_PROJECT_ROOT: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  // Set by the dev sandbox (`pnpm dev:sandbox`) for its fake Codex: marks a sandboxed server.
  FF_SANDBOX_SCENARIO: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  FF_A2UI_SPIKE: z.preprocess(parseOneZeroBoolean, z.boolean()).catch(false),
  FF_SANDBOX_CRASH_POINT_DIR: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  NODE_ENV: z.preprocess(toLowerString, NodeEnvSchema).catch('development'),
  WS_LOGS_PATH: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  FRONTEND_STATIC_PATH: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  BACKEND_PORT: PositiveIntEnvSchema.catch(3001),
  BACKEND_HOST: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  SHELL: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  DATABASE_PATH: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  MIGRATIONS_PATH: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  HEALTH_CHECK_INTERVAL_MS: PositiveIntEnvSchema.catch(300_000),
  MAX_SESSIONS_PER_WORKSPACE: PositiveIntEnvSchema.catch(5),
  AGENT_RUN_CONTEXT_RETENTION_DAYS: z
    .preprocess(
      toTrimmedString,
      z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number)
        .pipe(z.number().int().max(365_000))
    )
    .optional()
    .catch(undefined),
  AGENT_ACTIVE_PER_DEFINITION: PositiveIntEnvSchema.catch(1),
  AGENT_ACTIVE_GLOBAL: PositiveIntEnvSchema.catch(4),
  AGENT_WAITING_PER_DEFINITION: PositiveIntEnvSchema.catch(100),
  AGENT_SLACK_INTAKE_ENABLED: z.preprocess(parseBoolean, z.boolean()).catch(false),
  // Managed install: the tool-audit log is configured from these and cannot be changed in the app.
  // Accepts 1 and true: a lock that silently ignored `1` would fail open.
  TOOL_AUDIT_LOCKED: z
    .preprocess(
      (value) => typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase()),
      z.boolean()
    )
    .catch(false),
  TOOL_AUDIT_BUCKET: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TOOL_AUDIT_REGION: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TOOL_AUDIT_PREFIX: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TOOL_AUDIT_PROFILE: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TOOL_AUDIT_ENDPOINT_URL: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  TOOL_AUDIT_KMS_KEY_ID: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
  PR_DISCOVERY_CANDIDATE_LIMIT: PositiveIntEnvSchema.catch(100),
  PR_DISCOVERY_REPOSITORY_LIMIT: PositiveIntEnvSchema.catch(10),
  WEBSOCKET_MAX_FRAME_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .max(256 * 1024 * 1024)
    .catch(32 * 1024 * 1024),
  DEBUG_CHAT_WS: z.preprocess(parseBoolean, z.boolean()).catch(false),
  EVENT_COMPRESSION_ENABLED: z.preprocess(parseBoolean, z.boolean()).catch(true),
  WORKSPACE_METADATA_ENABLED: z.preprocess(parseBoolean, z.boolean()).catch(true),
  // How many workspaces may provision (worktree, setup scripts, agent start) at once.
  WORKSPACE_INIT_CONCURRENCY: PositiveIntEnvSchema.catch(1),
  WORKSPACE_METADATA_CODEX_MODEL: z
    .preprocess(toTrimmedString, z.string().min(1))
    .catch('gpt-6-luna'),
  WORKSPACE_METADATA_CLAUDE_MODEL: z.preprocess(toTrimmedString, z.string().min(1)).catch('haiku'),
  npm_package_version: z.preprocess(toTrimmedString, z.string()).optional().catch(undefined),
});

export type LogLevel = z.infer<typeof LogLevelSchema>;
