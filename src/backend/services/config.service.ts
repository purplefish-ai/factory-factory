/**
 * Configuration Service
 *
 * Centralized configuration management for FactoryFactory.
 * Handles environment variables, and runtime configuration.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { readAppVersion } from '@/backend/lib/app-version';
import { expandEnvVars, getDefaultBaseDir } from '@/backend/lib/env';
import { shouldAllowOwnLoopbackOrigin } from '@/backend/lib/request-trust';
import { ConfigEnvSchema } from './env-schemas';
import { createLogger } from './logger.service';

const logger = createLogger('config');

/**
 * Log levels for the logger service
 */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
type ConfigEnv = ReturnType<typeof ConfigEnvSchema.parse>;

/**
 * Logger configuration
 */
export interface LoggerConfig {
  level: LogLevel;
  prettyPrint: boolean;
  serviceName: string;
}

/**
 * Rate limiter configuration
 */
export interface RateLimiterConfig {
  claudeRequestsPerMinute: number;
  claudeRequestsPerHour: number;
  maxQueueSize: number;
  queueTimeoutMs: number;
}

/**
 * CORS configuration
 */
export interface CorsConfig {
  allowedOrigins: string[];
  trustedLocalCidrs?: string[];
  /**
   * When true, WebSocket upgrades carrying client-address headers
   * (x-forwarded-for, cf-connecting-ip, etc.) are accepted instead of
   * rejected. Enable only when the backend sits behind a trusted reverse
   * proxy that is the sole path to it (e.g. nginx -> 127.0.0.1).
   */
  trustProxyHeaders?: boolean;
  /**
   * Local dev only: disables Origin validation entirely across the Express
   * CORS middleware, WebSocket upgrades, and tRPC procedures, along with
   * tRPC's DNS-rebinding `Host` check.
   * Never enable in production or when the backend is reachable beyond
   * loopback — this removes the app's only defense against a malicious
   * webpage you have open calling the local API on your behalf.
   */
  disableCorsChecks?: boolean;
  /**
   * True while `BACKEND_HOST` keeps the server on loopback (unset or a
   * loopback address) and every allowed origin is a loopback origin. The
   * server's own `http:` loopback origin, on the port a request actually
   * arrived on, is then allowed without being listed, so a fallback port chosen
   * at bind time works without the launcher predicting it. Servers configured
   * with a public origin (reverse proxy, `ff tailscale`) keep the list as is.
   */
  allowOwnLoopbackOrigin?: boolean;
}

/** Remote access through `ff tailscale`. */
export interface TailscaleConfig {
  /** Factory Factory's HTTPS origin, e.g. `https://mac.tail123.ts.net`. */
  origin: string;
  hostname: string;
  /** The Serve port Factory Factory itself uses. */
  httpsPort: number;
}

/**
 * Debug configuration
 */
export interface DebugConfig {
  chatWebSocket: boolean;
}

/**
 * Event compression configuration for replay optimization
 */
export interface CompressionConfig {
  enabled: boolean;
}

/**
 * Pull request discovery configuration
 */
export interface PRDiscoveryLimits {
  candidateLimit: number;
  repositoryLimit: number;
}

/**
 * Application and provider release checks against the npm registry
 */
export interface ReleaseCheckConfig {
  /** `FF_UPDATE_CHECKS_ENABLED=false` (or `0`) turns every registry request off. */
  enabled: boolean;
  /** `FF_NPM_REGISTRY_URL`, without a trailing slash. */
  registryUrl: string;
}

/**
 * System configuration
 */
interface SystemConfig {
  // Directory paths
  baseDir: string;
  worktreeBaseDir: string;
  reposDir: string;
  debugLogDir: string;
  acpTraceLogsPath: string;
  claudeConfigDir: string;
  codexHome: string;
  codexSessionsDir: string;
  wsLogsPath: string;
  frontendStaticPath?: string;
  nodeExecPath: string;

  // Server settings
  backendPort: number;
  backendHost?: string;
  nodeEnv: 'development' | 'production' | 'test';
  webConcurrency?: number;
  shellPath: string;

  // Database (SQLite)
  databasePath: string;
  databasePathFromEnv?: string;
  migrationsPath?: string;

  // Health check settings
  healthCheckIntervalMs: number;

  websocketMaxFrameBytes: number;

  // Session limits
  maxSessionsPerWorkspace: number;

  // Pull request discovery limits
  prDiscovery: PRDiscoveryLimits;

  // Logger settings
  logger: LoggerConfig;

  // Rate limiter settings
  rateLimiter: RateLimiterConfig;

  // CORS settings
  cors: CorsConfig;

  // Debug settings
  debug: DebugConfig;

  // ACP/runtime settings
  acpStartupTimeoutMs: number;
  acpSessionCreationTimeoutMs: number;
  acpTraceLogsEnabled: boolean;
  wsLogsEnabled: boolean;
  runScriptProxyEnabled: boolean;
  emitBackendPort: boolean;
  tailscale: TailscaleConfig | null;

  // Event compression settings
  compression: CompressionConfig;

  // Workspace metadata settings
  workspaceMetadata: { enabled: boolean; codexModel: string; claudeModel: string };

  // Tool-audit log: locked and pre-filled by the environment on a managed install
  toolAudit: {
    locked: boolean;
    settings: Record<
      'bucket' | 'region' | 'prefix' | 'profile' | 'endpointUrl' | 'kmsKeyId',
      string
    >;
  };

  // App version
  appVersion: string;
}

/**
 * Build logger configuration from environment
 */
function buildLoggerConfig(nodeEnv: string, env: ConfigEnv): LoggerConfig {
  return {
    level: env.LOG_LEVEL,
    prettyPrint: nodeEnv !== 'production',
    serviceName: env.SERVICE_NAME,
  };
}

/**
 * Build rate limiter configuration from environment
 */
function buildRateLimiterConfig(env: ConfigEnv): RateLimiterConfig {
  return {
    claudeRequestsPerMinute: env.CLAUDE_RATE_LIMIT_PER_MINUTE,
    claudeRequestsPerHour: env.CLAUDE_RATE_LIMIT_PER_HOUR,
    maxQueueSize: env.RATE_LIMIT_QUEUE_SIZE,
    queueTimeoutMs: env.RATE_LIMIT_QUEUE_TIMEOUT_MS,
  };
}

/**
 * `ff tailscale` passes its HTTPS origin so the backend can share loopback
 * ports on the same machine name. Anything but a bare HTTPS origin disables it.
 */
function buildTailscaleConfig(env: ConfigEnv): TailscaleConfig | null {
  const rawOrigin = env.FF_TAILSCALE_ORIGIN;
  if (!rawOrigin) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(rawOrigin);
  } catch {
    return null;
  }
  const isBareOrigin =
    url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  if (url.protocol !== 'https:' || !isBareOrigin) {
    return null;
  }
  return {
    origin: url.origin,
    hostname: url.hostname,
    httpsPort: env.FF_TAILSCALE_HTTPS_PORT ?? (url.port ? Number(url.port) : 443),
  };
}

/**
 * Build CORS configuration from environment
 */
function buildCorsConfig(env: ConfigEnv): CorsConfig {
  const originsEnv = env.CORS_ALLOWED_ORIGINS;
  const trustedCidrsEnv = env.TRUSTED_LOCAL_CIDRS;
  const defaultOrigins = ['http://localhost:3000', 'http://localhost:3001'];

  const allowedOrigins = originsEnv ? originsEnv.split(',').map((o) => o.trim()) : defaultOrigins;

  return {
    allowedOrigins,
    trustedLocalCidrs: trustedCidrsEnv
      ? trustedCidrsEnv
          .split(',')
          .map((cidr) => cidr.trim())
          .filter(Boolean)
      : [],
    trustProxyHeaders: env.TRUST_PROXY_HEADERS,
    disableCorsChecks: env.DISABLE_CORS_CHECKS,
    allowOwnLoopbackOrigin: shouldAllowOwnLoopbackOrigin(env.BACKEND_HOST, allowedOrigins),
  };
}

function resolveShellPath(env: ConfigEnv): string {
  return env.SHELL ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/bash');
}

function loadToolAuditConfig(env: ConfigEnv): SystemConfig['toolAudit'] {
  return {
    locked: env.TOOL_AUDIT_LOCKED,
    settings: {
      bucket: env.TOOL_AUDIT_BUCKET ?? '',
      region: env.TOOL_AUDIT_REGION ?? '',
      prefix: env.TOOL_AUDIT_PREFIX ?? '',
      profile: env.TOOL_AUDIT_PROFILE ?? '',
      endpointUrl: env.TOOL_AUDIT_ENDPOINT_URL ?? '',
      kmsKeyId: env.TOOL_AUDIT_KMS_KEY_ID ?? '',
    },
  };
}

/**
 * Load system configuration from environment
 */
function loadSystemConfig(): SystemConfig {
  const env = ConfigEnvSchema.parse(process.env);
  // Expand any environment variables in BASE_DIR (e.g., $USER, $HOME)
  const rawBaseDir = env.BASE_DIR;
  const baseDir = rawBaseDir ? expandEnvVars(rawBaseDir) : getDefaultBaseDir();
  const expandedEnv = { ...process.env, BASE_DIR: baseDir };

  // Expand any environment variables in WORKTREE_BASE_DIR
  const rawWorktreeDir = env.WORKTREE_BASE_DIR;
  const worktreeBaseDir = rawWorktreeDir
    ? expandEnvVars(rawWorktreeDir, expandedEnv)
    : join(baseDir, 'worktrees');

  const nodeEnv = env.NODE_ENV;
  const debugLogDir = join(baseDir, 'debug');
  const acpTraceLogsEnabled = env.ACP_TRACE_LOGS_ENABLED ?? nodeEnv === 'development';
  const databasePathFromEnv = env.DATABASE_PATH
    ? expandEnvVars(env.DATABASE_PATH, expandedEnv)
    : undefined;
  const migrationsPath = env.MIGRATIONS_PATH
    ? expandEnvVars(env.MIGRATIONS_PATH, expandedEnv)
    : undefined;

  const config: SystemConfig = {
    // Directory paths
    baseDir,
    worktreeBaseDir,
    reposDir: env.REPOS_DIR ? expandEnvVars(env.REPOS_DIR, expandedEnv) : join(baseDir, 'repos'),
    debugLogDir,
    acpTraceLogsPath: env.ACP_TRACE_LOGS_PATH ?? join(debugLogDir, 'acp-events'),
    claudeConfigDir: env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
    codexHome: env.CODEX_HOME ?? join(homedir(), '.codex'),
    codexSessionsDir:
      env.CODEX_SESSIONS_DIR ?? join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions'),
    wsLogsPath: env.WS_LOGS_PATH ?? join(process.cwd(), '.context', 'ws-logs'),
    frontendStaticPath: env.FRONTEND_STATIC_PATH,
    nodeExecPath: process.execPath,

    // Server settings
    backendPort: env.BACKEND_PORT,
    backendHost: env.BACKEND_HOST,
    nodeEnv,
    webConcurrency: env.WEB_CONCURRENCY,
    shellPath: resolveShellPath(env),

    // Database (SQLite - defaults to ~/factory-factory/data.db)
    databasePath: databasePathFromEnv ?? join(baseDir, 'data.db'),
    databasePathFromEnv,
    migrationsPath,

    // Health check settings
    healthCheckIntervalMs: env.HEALTH_CHECK_INTERVAL_MS, // 5 minutes

    websocketMaxFrameBytes: env.WEBSOCKET_MAX_FRAME_BYTES,

    // Session limits
    maxSessionsPerWorkspace: env.MAX_SESSIONS_PER_WORKSPACE,

    // Pull request discovery limits
    prDiscovery: {
      candidateLimit: env.PR_DISCOVERY_CANDIDATE_LIMIT,
      repositoryLimit: env.PR_DISCOVERY_REPOSITORY_LIMIT,
    },

    // Logger settings
    logger: buildLoggerConfig(nodeEnv, env),

    // Rate limiter settings
    rateLimiter: buildRateLimiterConfig(env),

    // CORS settings
    cors: buildCorsConfig(env),

    // Debug settings
    debug: {
      chatWebSocket: env.DEBUG_CHAT_WS,
    },

    // ACP/runtime settings
    acpStartupTimeoutMs: env.ACP_STARTUP_TIMEOUT_MS,
    acpSessionCreationTimeoutMs: env.ACP_SESSION_CREATION_TIMEOUT_MS,
    acpTraceLogsEnabled,
    wsLogsEnabled: env.WS_LOGS_ENABLED,
    runScriptProxyEnabled: env.FF_RUN_SCRIPT_PROXY_ENABLED,
    emitBackendPort: env.FF_EMIT_BACKEND_PORT,
    tailscale: buildTailscaleConfig(env),

    // Event compression settings
    compression: {
      enabled: env.EVENT_COMPRESSION_ENABLED,
    },

    // Workspace metadata settings
    workspaceMetadata: {
      enabled: env.WORKSPACE_METADATA_ENABLED,
      codexModel: env.WORKSPACE_METADATA_CODEX_MODEL,
      claudeModel: env.WORKSPACE_METADATA_CLAUDE_MODEL,
    },

    toolAudit: loadToolAuditConfig(env),

    // App version
    appVersion: readAppVersion() ?? 'unknown',
  };

  return config;
}

/** Read apart from `SystemConfig`, like release checks: tests construct that shape directly. */
function loadWorkspaceInitConcurrency(): number {
  return ConfigEnvSchema.parse(process.env).WORKSPACE_INIT_CONCURRENCY;
}

/** Release checks, like event-agent limits, stay out of the public configuration shape. */
function loadReleaseCheckConfig(): ReleaseCheckConfig {
  const env = ConfigEnvSchema.parse(process.env);
  return { enabled: env.FF_UPDATE_CHECKS_ENABLED, registryUrl: env.FF_NPM_REGISTRY_URL };
}

/** `FF_ALLOW_MIGRATION_WITHOUT_BACKUP=1`: migrate even when the pre-migration backup fails. */
function loadAllowMigrationWithoutBackup(): boolean {
  return ConfigEnvSchema.parse(process.env).FF_ALLOW_MIGRATION_WITHOUT_BACKUP;
}

/** `FF_PROJECT_ROOT`: when set, new projects must live inside it (the dev sandbox sets it). */
function loadProjectRoot(): string | null {
  return ConfigEnvSchema.parse(process.env).FF_PROJECT_ROOT ?? null;
}

/**
 * `FF_SANDBOX_CRASH_POINT_DIR`: where the dev sandbox arms crash points (see crash-point.ts).
 * Honoured only together with `FF_SANDBOX_SCENARIO`, which the sandbox always sets, so the
 * variable alone, set by accident in a normal install, arms nothing.
 */
function loadSandboxCrashPointDir(): string | null {
  const env = ConfigEnvSchema.parse(process.env);
  return env.FF_SANDBOX_SCENARIO ? (env.FF_SANDBOX_CRASH_POINT_DIR ?? null) : null;
}

/** An isolated dev sandbox is required because the prototype uses a disposable sidecar. */
function loadA2uiSpikeEnabled(): boolean {
  const env = ConfigEnvSchema.parse(process.env);
  return Boolean(env.FF_SANDBOX_SCENARIO && env.FF_A2UI_SPIKE);
}

/**
 * `CLAUDE_CODE_EXECUTABLE` for the application's direct Claude Agent SDK queries, honoured only
 * in the dev sandbox (`FF_SANDBOX_SCENARIO` set), whose fake CLI speaks this SDK. The SDK and its
 * bundled CLI are a version-locked pair, so outside the sandbox a user's own CLI never replaces it.
 */
function loadSandboxClaudeCodeExecutable(): string | null {
  const env = ConfigEnvSchema.parse(process.env);
  return env.FF_SANDBOX_SCENARIO ? env.CLAUDE_CODE_EXECUTABLE || null : null;
}

/** Event-agent limits are separate from the public application configuration shape. */
function loadAgentRuntimeLimits() {
  const env = ConfigEnvSchema.parse(process.env);
  return {
    runContextRetentionMs:
      env.AGENT_RUN_CONTEXT_RETENTION_DAYS === undefined
        ? null
        : env.AGENT_RUN_CONTEXT_RETENTION_DAYS * 86_400_000,
    activePerDefinition: env.AGENT_ACTIVE_PER_DEFINITION,
    activeGlobal: env.AGENT_ACTIVE_GLOBAL,
    waitingPerDefinition: env.AGENT_WAITING_PER_DEFINITION,
    waitingExpiryMs: 24 * 60 * 60 * 1000,
    // A STARTING trigger whose baseline never resolves returns to PAUSED.
    activationExpiryMs: 30 * 60 * 1000,
    // A Slack test message must arrive in every selected channel within this window.
    slackActivationExpiryMs: 10 * 60 * 1000,
    /** Children hold a settled-looking run at most this long after its own initial turn ended. */
    childHoldDeadlineMs: 24 * 60 * 60 * 1000,
    githubPagesPerCycle: 10,
    evaluationBatchSize: 100,
    queueBatchSize: 100,
    retryDelaysMs: [30_000, 120_000, 600_000],
    /** Slack Socket Mode intake stays off until a live check against a test app passes. */
    slackIntakeEnabled: env.AGENT_SLACK_INTAKE_ENABLED,
  };
}

/**
 * Event-filter classification is fixed to each provider's default small model;
 * the live fixture gate in agent-definition/testing/classifier-gate.json is
 * measured against exactly these models, so they are not user-overridable.
 */
const AGENT_EVENT_CLASSIFIER = {
  claudeModel: 'haiku',
  codexModel: 'gpt-6-luna',
  timeoutMs: 30_000,
  maxConcurrent: 2,
} as const;

/** Configuration Service class. */
class ConfigService {
  private config: SystemConfig;
  private agentRuntimeLimits = loadAgentRuntimeLimits();
  private releaseCheck = loadReleaseCheckConfig();
  private workspaceInitConcurrency = loadWorkspaceInitConcurrency();
  private projectRoot = loadProjectRoot();
  private sandboxCrashPointDir = loadSandboxCrashPointDir();
  private sandboxClaudeCodeExecutable = loadSandboxClaudeCodeExecutable();
  private a2uiSpikeEnabled = loadA2uiSpikeEnabled();

  constructor() {
    this.config = loadSystemConfig();
    this.validateConfig();
  }

  /**
   * Validate configuration
   */
  private validateConfig(): void {
    const warnings: string[] = [];
    const errors: string[] = [];

    // SQLite database path is always set (has default), no validation needed

    if (this.config.cors.disableCorsChecks) {
      warnings.push(
        'DISABLE_CORS_CHECKS is enabled: Origin validation is disabled for HTTP CORS, ' +
          'WebSocket upgrades, and tRPC trusted-local checks. Local dev only - never run ' +
          'with this set in a deployed or reverse-proxied environment.'
      );
    }

    // Log warnings
    warnings.forEach((w) => logger.warn(w));

    // Throw on errors
    if (errors.length > 0) {
      errors.forEach((e) => logger.error(e));
      if (this.config.nodeEnv === 'production') {
        throw new Error(`Configuration errors: ${errors.join(', ')}`);
      }
    }
  }

  /**
   * Get the full system configuration
   */
  getSystemConfig(): SystemConfig {
    return { ...this.config };
  }

  /**
   * Get environment (development/production/test)
   */
  getEnvironment(): 'development' | 'production' | 'test' {
    return this.config.nodeEnv;
  }

  /**
   * Check if running in production
   */
  isProduction(): boolean {
    return this.config.nodeEnv === 'production';
  }

  /**
   * Check if running in development
   */
  isDevelopment(): boolean {
    return this.config.nodeEnv === 'development';
  }

  /**
   * Get backend server port
   */
  getBackendPort(): number {
    return this.config.backendPort;
  }

  /**
   * Get backend server host override (if configured)
   */
  getBackendHost(): string | undefined {
    return this.config.backendHost;
  }

  /**
   * Get shell path used for spawning terminal subprocesses
   */
  getShellPath(): string {
    return this.config.shellPath;
  }

  /**
   * Get base directory for all FactoryFactory data
   */
  getBaseDir(): string {
    return this.config.baseDir;
  }

  isA2uiSpikeEnabled(): boolean {
    return this.a2uiSpikeEnabled;
  }

  /**
   * Get worktree base directory
   */
  getWorktreeBaseDir(): string {
    return this.config.worktreeBaseDir;
  }

  /**
   * Get repos directory for cloned GitHub repositories
   */
  getReposDir(): string {
    return this.config.reposDir;
  }

  /**
   * Get debug log directory
   */
  getDebugLogDir(): string {
    return this.config.debugLogDir;
  }

  /**
   * Get ACP startup timeout in milliseconds
   */
  getAcpStartupTimeoutMs(): number {
    return this.config.acpStartupTimeoutMs;
  }

  /**
   * Get the ACP session creation and model configuration timeout in milliseconds
   */
  getAcpSessionCreationTimeoutMs(): number {
    return this.config.acpSessionCreationTimeoutMs;
  }

  /**
   * Check if ACP trace logging is enabled
   */
  isAcpTraceLoggingEnabled(): boolean {
    return this.config.acpTraceLogsEnabled;
  }

  /**
   * Get ACP trace logs path
   */
  getAcpTraceLogsPath(): string {
    return this.config.acpTraceLogsPath;
  }

  /**
   * Get database file path (SQLite)
   */
  getDatabasePath(): string {
    return this.config.databasePath;
  }

  /**
   * Get DATABASE_PATH when explicitly configured in env
   */
  getDatabasePathFromEnv(): string | undefined {
    return this.config.databasePathFromEnv;
  }

  /**
   * Get migrations path (if configured)
   */
  getMigrationsPath(): string | undefined {
    return this.config.migrationsPath;
  }

  /**
   * Get the executable that runs bundled Node entrypoints
   */
  getNodeExecPath(): string {
    return this.config.nodeExecPath;
  }

  /**
   * Get a copy of the current process environment for child process spawning
   */
  getChildProcessEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      CODEX_HOME: this.config.codexHome,
      CODEX_SESSIONS_DIR: this.config.codexSessionsDir,
    };
  }

  /**
   * Get max sessions per workspace
   */
  getMaxSessionsPerWorkspace(): number {
    return this.config.maxSessionsPerWorkspace;
  }

  /** Get event-agent concurrency and waiting limits. */
  getAgentRuntimeLimits() {
    return { ...this.agentRuntimeLimits };
  }

  /** Get pull request discovery limits. */
  getPRDiscoveryLimits(): PRDiscoveryLimits {
    return { ...this.config.prDiscovery };
  }

  /**
   * Get rate limiter configuration
   */
  getRateLimiterConfig(): RateLimiterConfig {
    return { ...this.config.rateLimiter };
  }

  /**
   * Get CORS configuration
   */
  getCorsConfig(): CorsConfig {
    return {
      allowedOrigins: [...this.config.cors.allowedOrigins],
      trustedLocalCidrs: [...(this.config.cors.trustedLocalCidrs ?? [])],
      trustProxyHeaders: this.config.cors.trustProxyHeaders,
      disableCorsChecks: this.config.cors.disableCorsChecks,
      allowOwnLoopbackOrigin: this.config.cors.allowOwnLoopbackOrigin,
    };
  }

  /**
   * Get the validated authoritative frame and logical replay byte budget.
   */
  getWebSocketConfig(): { maxFrameBytes: number } {
    return { maxFrameBytes: this.config.websocketMaxFrameBytes };
  }

  /** Get debug configuration. */
  getDebugConfig(): DebugConfig {
    return { ...this.config.debug };
  }

  /**
   * Get WebSocket logs path
   */
  getWsLogsPath(): string {
    return this.config.wsLogsPath;
  }

  /**
   * Check if session WebSocket file logging is enabled
   */
  isWsLogsEnabled(): boolean {
    return this.config.wsLogsEnabled;
  }

  /**
   * Get runtime WEB_CONCURRENCY hint if configured
   */
  getWebConcurrency(): number | undefined {
    return this.config.webConcurrency;
  }

  /**
   * Check if run-script proxy is enabled
   */
  isRunScriptProxyEnabled(): boolean {
    return this.config.runScriptProxyEnabled;
  }

  /** Whether launchers wait for the `BACKEND_PORT:<port>` startup line. */
  shouldEmitBackendPort(): boolean {
    return this.config.emitBackendPort || this.config.runScriptProxyEnabled;
  }

  /** Whether, and where, application and provider release checks reach the npm registry. */
  getReleaseCheckConfig(): ReleaseCheckConfig {
    return { ...this.releaseCheck };
  }

  /** Whether a failed pre-migration backup may be skipped (`FF_ALLOW_MIGRATION_WITHOUT_BACKUP=1`). */
  getAllowMigrationWithoutBackup(): boolean {
    // Read at the call, not cached: `ff` loads `.env` after its static imports.
    return loadAllowMigrationWithoutBackup();
  }

  /** The directory new projects must live in, or null when they may live anywhere. */
  getProjectRoot(): string | null {
    return this.projectRoot;
  }

  /** The directory whose files arm crash points, or null outside the dev sandbox. */
  getSandboxCrashPointDir(): string | null {
    return this.sandboxCrashPointDir;
  }

  /** The `ff tailscale` origin used to share loopback ports, if any. */
  getTailscaleConfig(): TailscaleConfig | null {
    return this.config.tailscale;
  }

  /**
   * Get the native-default Codex profile directory.
   */
  getCodexHome(): string {
    return this.config.codexHome;
  }

  /** Get native-default history, including the legacy sessions-directory override. */
  getCodexSessionsDir(): string {
    return this.config.codexSessionsDir;
  }

  /** Get the Claude config directory path. */
  getClaudeConfigDir(): string {
    return this.config.claudeConfigDir;
  }

  /**
   * The fake Claude CLI the dev sandbox names in CLAUDE_CODE_EXECUTABLE, for the direct SDK
   * queries; null outside the sandbox, where they keep the SDK's bundled CLI.
   */
  getSandboxClaudeCodeExecutable(): string | null {
    return this.sandboxClaudeCodeExecutable;
  }

  /**
   * Get frontend static path (if configured)
   */
  getFrontendStaticPath(): string | undefined {
    return this.config.frontendStaticPath;
  }

  getWorkspaceMetadataConfig() {
    return { ...this.config.workspaceMetadata };
  }

  /** How many workspace initializations may provision at once; at least 1. */
  getWorkspaceInitConcurrency(): number {
    return this.workspaceInitConcurrency;
  }

  /** Event-filter classifier settings, separate from automation execution settings. */
  getAgentEventClassifierConfig() {
    return { ...AGENT_EVENT_CLASSIFIER };
  }

  /** A managed install sets TOOL_AUDIT_LOCKED=1: the audit log cannot be changed in the app. */
  getToolAuditLock(): SystemConfig['toolAudit'] {
    const { locked, settings } = this.config.toolAudit;
    return { locked, settings: { ...settings } };
  }

  /**
   * Get app version
   */
  getAppVersion(): string {
    return this.config.appVersion;
  }

  /**
   * Get event compression configuration for replay optimization
   */
  getCompressionConfig(): CompressionConfig {
    return { ...this.config.compression };
  }

  /**
   * Reload configuration from environment
   */
  reload(): void {
    this.config = loadSystemConfig();
    this.agentRuntimeLimits = loadAgentRuntimeLimits();
    this.releaseCheck = loadReleaseCheckConfig();
    this.workspaceInitConcurrency = loadWorkspaceInitConcurrency();
    this.projectRoot = loadProjectRoot();
    this.sandboxCrashPointDir = loadSandboxCrashPointDir();
    this.sandboxClaudeCodeExecutable = loadSandboxClaudeCodeExecutable();
    this.a2uiSpikeEnabled = loadA2uiSpikeEnabled();
    this.validateConfig();
    logger.info('Configuration reloaded');
  }
}

// Export singleton instance
export const configService = new ConfigService();
