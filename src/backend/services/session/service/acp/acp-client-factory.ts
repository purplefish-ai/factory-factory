import { type ChildProcess, spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { createLogger, getCurrentProcessEnv } from '@/backend/services/logger.service';
import type { ShellRepositoryContext } from '@/shared/acp-protocol/runtime-observation';
import type { LoadSessionResponse, SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { stopAdapter } from './acp-adapter-stop';
import { verifyClaudeSessionAccount } from './acp-claude-account';
import { AcpClientHandler } from './acp-client-handler';
import { createAcpConnection, type AcpConnection } from './acp-connection';
import { isAcpHistoryReplayEnd } from './acp-history-replay';
import { observeAcpStderr, redactWorkspaceMcpOutput } from './acp-mcp-output';
import { applyAcpStartupModel } from './acp-model-selection';
import { AcpNativeSessionTracker } from './acp-native-session-tracker';
import { type RuntimeOwnership, stopOwnedRuntimeGroup } from './acp-owned-group';
import { AcpProcessHandle } from './acp-process-handle';
import type { AcpRuntimeMetadata, AcpStartupSignal } from './acp-runtime-contracts';
import { wireAcpRuntimeErrorHandler } from './acp-runtime-error-handler';
import {
  AcpBrowseSessionUnavailableError,
  createAcpResumeError,
  getAcpErrorLogDetails,
  isAcpSessionInUseError,
  isMissingConversation,
  MissingConversationError,
} from './acp-runtime-errors';
import type {
  AcpRuntimeEvent,
  AcpRuntimeEventHandlers,
  AcpSessionCreationOutcome,
} from './acp-runtime-events';
import {
  createAcpSpawnError,
  resolveProviderAcpSpawnCommand,
  type SpawnCommand,
  validateAcpWorkingDir,
  withTimeout,
} from './acp-runtime-spawn';
import { ndJsonStream, PROTOCOL_VERSION } from './acp-sdk-values';
import { requireSessionConfigOptions } from './acp-session-config-options';
import { toAcpSessionId } from './acp-session-identity';
import { supportsAcpSteering } from './acp-steering';
import {
  createNormalizedAcpReadableStream,
  observeAcpWritableStream,
} from './acp-stream-normalizer';
import type { AcpClientOptions } from './types';

const logger = createLogger('acp-runtime-manager');
const DEFAULT_ACP_STARTUP_TIMEOUT_MS = 30_000;
// Session creation (new/load/resume) and the follow-up model configuration run
// provider-side work that can block for tens of seconds on a slow machine, while
// the initialize handshake stays fast. A slow start should not become a failure.
const DEFAULT_ACP_SESSION_CREATION_TIMEOUT_MS = 120_000;
const GIT_REPOSITORY_CONTEXT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_CONFIG',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
];

function normalizeTimeoutMs(timeoutMs: number, fallbackMs: number): number {
  return Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : fallbackMs;
}

export type CreateAcpClientParams = {
  sessionId: string;
  options: AcpClientOptions;
  handlers: AcpRuntimeEventHandlers;
  metadata: AcpRuntimeMetadata;
  shutdownSignal: AcpStartupSignal;
  stopSignal: AcpStartupSignal;
  workspaceMcpSecret?: string;
  shouldDispatchRuntimeError(child: ChildProcess): boolean;
  discardFailedResumeReplay?(): void;
  onOwnedProcessSpawned?(
    child: ChildProcess,
    group: number | undefined,
    unsupported: boolean
  ): () => Promise<'LOCAL_RUNTIME_GROUP_STOPPED' | 'UNKNOWN'>;
};

function resolveSpawnCommand(options: AcpClientOptions): SpawnCommand {
  if (options.adapterBinaryPath) {
    return {
      command: options.adapterBinaryPath,
      args: [],
      commandLabel: options.adapterBinaryPath,
    };
  }
  const spawnCommand = resolveProviderAcpSpawnCommand(options.provider);
  if (options.provider === 'CODEX' && spawnCommand.args.length > 0) {
    const relay = new URL('./codex-hook-relay.mjs', import.meta.url).href.replace(
      /\.asar([/\\])/g,
      '.asar.unpacked$1'
    );
    spawnCommand.args.unshift('--import', relay);
  }
  return spawnCommand;
}

function createAdapterEnvironment(
  options: AcpClientOptions,
  runtimeEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const isCodex = options.provider === 'CODEX';
  const env = {
    ...runtimeEnv,
    BROWSER: 'none',
    ELECTRON_RUN_AS_NODE: '1',
    ...(isCodex ? { DOTENV_CONFIG_QUIET: 'true', DISABLE_MCP_CONFIG_FILTERING: 'true' } : {}),
  };
  if (isCodex && options.resumeProviderSessionId && options.model && options.model !== 'default') {
    // Codex compares models during load, before ACP can set a session option.
    const config = runtimeEnv.CODEX_CONFIG
      ? z.record(z.string(), z.unknown()).nullable().parse(JSON.parse(runtimeEnv.CODEX_CONFIG))
      : undefined;
    return { ...env, CODEX_CONFIG: JSON.stringify({ ...config, model: options.model }) };
  }
  return env;
}

function getPrCreateLaunchContext(env: NodeJS.ProcessEnv): ShellRepositoryContext {
  const homeDirectory = env.HOME && isAbsolute(env.HOME) ? env.HOME : undefined;
  return {
    ...(homeDirectory ? { homeDirectory } : {}),
    hasRepositoryContextOverride:
      // Git treats an explicitly empty repository or config path as configured.
      GIT_REPOSITORY_CONTEXT_ENV_KEYS.some((key) => env[key] !== undefined) ||
      Boolean(
        env.GH_REPO || env.GH_CONFIG_DIR || env.XDG_CONFIG_HOME || env.GIT_CONFIG_PARAMETERS
      ) ||
      Boolean(env.GH_HOST && env.GH_HOST.toLowerCase() !== 'github.com') ||
      (env.HOME !== undefined && homeDirectory === undefined) ||
      Number(env.GIT_CONFIG_COUNT) > 0,
  };
}

export class AcpClientFactory {
  private dataOwner?: RuntimeOwnership;
  configureDataOwner(owner: RuntimeOwnership) {
    this.dataOwner = owner;
  }

  private acpStartupTimeoutMs = DEFAULT_ACP_STARTUP_TIMEOUT_MS;
  private acpSessionCreationTimeoutMs = DEFAULT_ACP_SESSION_CREATION_TIMEOUT_MS;
  private childProcessEnvProvider: () => NodeJS.ProcessEnv = getCurrentProcessEnv;

  constructor(options?: { acpStartupTimeoutMs?: number; acpSessionCreationTimeoutMs?: number }) {
    this.setAcpStartupTimeoutMs(options?.acpStartupTimeoutMs ?? DEFAULT_ACP_STARTUP_TIMEOUT_MS);
    this.setAcpSessionCreationTimeoutMs(
      options?.acpSessionCreationTimeoutMs ?? DEFAULT_ACP_SESSION_CREATION_TIMEOUT_MS
    );
  }

  /** Deadline for the ACP initialize handshake. */
  setAcpStartupTimeoutMs(timeoutMs: number): void {
    this.acpStartupTimeoutMs = normalizeTimeoutMs(timeoutMs, DEFAULT_ACP_STARTUP_TIMEOUT_MS);
  }

  /** Deadline for provider session new/load/resume and startup model configuration. */
  setAcpSessionCreationTimeoutMs(timeoutMs: number): void {
    this.acpSessionCreationTimeoutMs = normalizeTimeoutMs(
      timeoutMs,
      DEFAULT_ACP_SESSION_CREATION_TIMEOUT_MS
    );
  }

  configureEnvironment(options: { childProcessEnvProvider: () => NodeJS.ProcessEnv }): void {
    this.childProcessEnvProvider = options.childProcessEnvProvider;
  }

  async createClient(params: CreateAcpClientParams): Promise<AcpProcessHandle> {
    const { sessionId, options, handlers, metadata, shutdownSignal, stopSignal } = params;
    const startupTimeoutMs = this.acpStartupTimeoutMs;
    const sessionCreationTimeoutMs = this.acpSessionCreationTimeoutMs;
    validateAcpWorkingDir(options.workingDir);

    const spawnCommand = resolveSpawnCommand(options);
    const isCodex = options.provider === 'CODEX';
    logger.info('Spawning ACP subprocess', {
      sessionId,
      command: spawnCommand.command,
      args: spawnCommand.args,
      provider: options.provider,
      workingDir: options.workingDir,
    });

    const accountContext = isCodex ? options.codexAccountContext : options.claudeAccountContext;
    const runtimeEnv = accountContext?.env ?? this.childProcessEnvProvider();
    const leadsGroup = process.platform !== 'win32';
    const ownsGroup = options.ownedProcessGroup === true && leadsGroup;
    const adapterEnv = createAdapterEnvironment(options, runtimeEnv);
    // Its own group holds the provider CLI the adapter starts, so stop can wait for both.
    const claim = this.dataOwner
      ? await this.dataOwner.reserve(sessionId, metadata.incarnationId)
      : undefined;
    let child: ChildProcess;
    try {
      options.assertCurrentSync?.();
      this.dataOwner?.assertCurrent();
      child = spawn(spawnCommand.command, spawnCommand.args, {
        cwd: options.workingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: adapterEnv,
        detached: leadsGroup,
      });
    } catch (error) {
      await claim?.release();
      throw error;
    }
    const processGroup = leadsGroup ? child.pid : undefined;

    const cleanupOwned = registerOwnedSpawn(params, child, ownsGroup, runtimeEnv);
    const prCreateLaunchContext = isCodex ? undefined : getPrCreateLaunchContext(adapterEnv);

    let spawned = child.pid !== undefined;
    let spawnFailed = false;
    child.once('spawn', () => {
      spawned = true;
    });
    let startupErrorListener: ((error: unknown) => void) | null = null;
    const startupError = new Promise<never>((_resolve, reject) => {
      startupErrorListener = (error: unknown) => {
        spawnFailed = isDefinitiveSpawnFailure(spawned, child);
        reject(createAcpSpawnError(spawnCommand.commandLabel, error));
      };
      child.once('error', startupErrorListener);
    });
    const startupErrorSettled = startupError.catch(() => undefined);

    wireAcpRuntimeErrorHandler(child, sessionId, handlers, metadata, () =>
      params.shouldDispatchRuntimeError(child)
    );

    const mcpGrant = params.workspaceMcpSecret;
    const logStderr = (data: string) => {
      handlers.onAcpLog?.(options.sessionId, {
        eventType: 'acp_stderr',
        data,
      });
    };
    observeAcpStderr(child.stderr, logStderr, mcpGrant);

    try {
      if (claim) {
        if (!child.pid) {
          await startupError;
        }
        await claim.register(child);
      }
      if (!(child.stdout && child.stdin)) {
        throw new Error('ACP subprocess stdio streams not available');
      }
      const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
      const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;
      const stream = ndJsonStream(
        output,
        mcpGrant ? redactWorkspaceMcpOutput(input, mcpGrant) : input
      );
      let replayingHistory = Boolean(options.resumeProviderSessionId);
      const onEvent = (sid: string, event: AcpRuntimeEvent) => {
        // ACP notices are live even when they arrive during session/load.
        if (event.type === 'acp_session_update' && event.update.sessionUpdate === 'notice') {
          handlers.onAcpEvent?.(sid, event);
          return;
        }
        // Raw tracking can read ahead of SDK notifications; use their delivered marker.
        if (event.type === 'acp_session_update' && isAcpHistoryReplayEnd(event.update)) {
          replayingHistory = false;
        }
        if (replayingHistory && handlers.consumeReplayEvent?.(sid, event)) {
          return;
        }
        if (replayingHistory && event.type === 'acp_session_update') {
          handlers.onAcpEvent?.(sid, { ...event, isHistoryReplay: true });
          return;
        }
        handlers.onAcpEvent?.(sid, event);
      };
      const nativeSessionTracker = new AcpNativeSessionTracker({
        groupCodexGenerations: isCodex,
        onSubagentsChanged: (event) =>
          onEvent(sessionId, {
            type: 'acp_subagents_changed',
            subagentId: event.subagentId,
            change: event.change,
          }),
        onTaskStatusChanged: (active) =>
          onEvent(sessionId, { type: 'acp_task_status_changed', active }),
        // The tracker emits only live child tools and can see the replay marker
        // on the wire before the SDK delivers it.
        onSubagentToolUpdate: (subagentId, update) =>
          handlers.onAcpEvent?.(sessionId, {
            type: 'acp_subagent_tool_update',
            subagentId,
            update,
            ...(prCreateLaunchContext
              ? {
                  prCreateObservation: {
                    timestamp: new Date(),
                    launchContext: prCreateLaunchContext,
                  },
                }
              : {}),
          }),
      });
      if (options.resumeProviderSessionId) {
        nativeSessionTracker.setRootSessionId(
          toAcpSessionId(options.provider, options.resumeProviderSessionId)
        );
        nativeSessionTracker.beginHistoryReplay(isCodex);
      }
      const normalizedStream = {
        writable: observeAcpWritableStream(stream.writable, (message) =>
          nativeSessionTracker.onRawRequest(message)
        ),
        readable: createNormalizedAcpReadableStream(stream.readable, (message) =>
          nativeSessionTracker.onRawMessage(message)
        ),
      };

      const connection = createAcpConnection(
        new AcpClientHandler(sessionId, onEvent, handlers.permissionBridge, handlers.onAcpLog),
        normalizedStream
      );
      const startupCancelOn = Promise.race([
        startupErrorSettled,
        shutdownSignal.promise.catch(() => undefined),
        stopSignal.promise.catch(() => undefined),
      ]);

      const initResult = await Promise.race([
        withTimeout({
          promise: connection.initialize({
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
              plan: {},
              session: { compaction: {}, notices: {} },
              subagents: {},
              elicitation: { form: {}, url: {} },
              _meta: {
                terminal_output_delta: true,
                // Native subagents and background tasks use the JetBrains AIR
                // extension. As of claude-agent-acp 0.114.0 and codex-acp
                // 2.12.1 neither adapter advertises child cancellation in it,
                // so child rows stay browseable without Stop.
                jetbrains: {
                  air: {
                    version: 1,
                    capabilities: ['asyncTasks', 'sessionFailure', 'loadReplayEnd'],
                  },
                },
              },
            },
            clientInfo: {
              name: 'factory-factory',
              title: 'Factory Factory',
              version: '1.2.0',
            },
          }),
          timeoutMs: startupTimeoutMs,
          description: 'initialize handshake',
          cancelOn: startupCancelOn,
        }),
        startupError,
        shutdownSignal.promise,
        stopSignal.promise,
      ]);
      logger.info('ACP connection initialized', {
        sessionId,
        agentCapabilities: initResult.agentCapabilities,
      });

      if (options.beforeSessionCreation) {
        await Promise.race([
          // Local history previously completed before ACP startup. Keep its
          // wait cancellable without imposing a provider RPC deadline on IO.
          options.beforeSessionCreation(),
          startupError,
          shutdownSignal.promise,
          stopSignal.promise,
        ]);
      }

      const agentCapabilities = initResult.agentCapabilities ?? {};
      nativeSessionTracker.setCapabilities(agentCapabilities);
      const sessionInfo = await Promise.race([
        withTimeout({
          promise: this.createOrResumeSession(
            connection,
            sessionId,
            options,
            agentCapabilities,
            () => {
              replayingHistory = false;
              nativeSessionTracker.resetSession();
              params.discardFailedResumeReplay?.();
            }
          ).then(async (sessionInfo) => {
            const profile = options.claudeAccountContext;
            if (profile && profile.accountId !== null) {
              await verifyClaudeSessionAccount(connection, profile.email);
              await profile.recheckIdentity();
            }
            return sessionInfo;
          }),
          timeoutMs: sessionCreationTimeoutMs,
          description: 'session creation',
          cancelOn: startupCancelOn,
        }),
        startupError,
        shutdownSignal.promise,
        stopSignal.promise,
      ]);

      replayingHistory = false;
      nativeSessionTracker.setRootSessionId(
        toAcpSessionId(options.provider, sessionInfo.providerSessionId)
      );
      nativeSessionTracker.completeHistoryReplay();
      const handle = new AcpProcessHandle({
        nativeSessionTracker,
        permissionBridge: handlers.permissionBridge,
        connection,
        child,
        provider: options.provider,
        providerBinding: {
          accountId: accountContext?.accountId ?? null,
          workingDir: options.workingDir,
        },
        providerSessionId: sessionInfo.providerSessionId,
        sessionCreationOutcome: sessionInfo.outcome,
        agentCapabilities,
        supportsSteering: supportsAcpSteering(initResult._meta),
      });
      handle.processGroup = processGroup;
      registerOwnedGroup(handle, ownsGroup, options, runtimeEnv);
      handle.configOptions =
        options.purpose === 'browse'
          ? sessionInfo.configOptions
          : await Promise.race([
              withTimeout({
                promise: applyAcpStartupModel({
                  connection,
                  provider: options.provider,
                  providerSessionId: handle.acpSessionId,
                  configOptions: sessionInfo.configOptions,
                  model: options.model,
                }),
                timeoutMs: sessionCreationTimeoutMs,
                description: 'model configuration',
                cancelOn: startupCancelOn,
              }),
              startupError,
              shutdownSignal.promise,
              stopSignal.promise,
            ]);
      return handle;
    } catch (error) {
      if (claim && spawnFailed) {
        await claim.release();
      }
      await cleanupEventRuntimeFailure(
        { child, processGroup },
        sessionId,
        options.ownedProcessGroup === true,
        error,
        cleanupOwned,
        spawnFailed
      );
      throw error;
    } finally {
      if (startupErrorListener) {
        child.removeListener('error', startupErrorListener);
        startupErrorListener = null;
      }
    }
  }

  private async createOrResumeSession(
    connection: AcpConnection,
    sessionId: string,
    options: AcpClientOptions,
    agentCapabilities: Record<string, unknown>,
    discardFailedResumeReplay?: () => void
  ): Promise<{
    providerSessionId: string;
    configOptions: SessionConfigOption[];
    outcome: AcpSessionCreationOutcome;
  }> {
    const storedId = options.resumeProviderSessionId;
    const browseOnly = options.purpose === 'browse';
    const mcpServers = (options.mcpServers ?? []).map((server) => ({
      name: server.name,
      command: server.command,
      args: server.args,
      env: Object.entries(server.env).map(([name, value]) => ({ name, value })),
    }));
    // Guard the adapter fallback itself. Ordinary human turns retain their normal
    // startup configuration even when this conversation must already exist.
    const bound = await this.dataOwner?.requiresExistingConversation(sessionId);
    const replacement = bound
      ? await this.replacementForQueue(sessionId, options, agentCapabilities)
      : null;
    if (replacement?.reason !== 'requested') {
      const resumed = await this.tryLoadStoredSession(
        connection,
        sessionId,
        bound ? { ...options, resumePolicy: 'require_existing' } : options,
        agentCapabilities,
        mcpServers
      ).catch((error: unknown) => {
        if (replacement && error instanceof MissingConversationError) {
          return null;
        }
        throw error;
      });
      if (resumed) {
        await this.dataOwner?.recordConversation?.(sessionId, null);
        return { ...resumed, outcome: { kind: 'resumed' } };
      }
    }

    if ((bound && !replacement) || options.resumePolicy === 'require_existing') {
      throw new Error('Cannot restore the existing provider conversation');
    }
    if (browseOnly) {
      throw new AcpBrowseSessionUnavailableError(
        storedId
          ? 'Provider does not support restoring this session for sub-agent browsing.'
          : 'Stored provider session is required for sub-agent browsing.'
      );
    }

    if (storedId && options.provider === 'CODEX' && !replacement) {
      throw new Error('Codex does not support restoring the saved conversation');
    }
    if (storedId) {
      discardFailedResumeReplay?.();
    }
    const sessionResult = await connection.newSession({ cwd: options.workingDir, mcpServers });
    if (!storedId && !browseOnly) {
      await this.dataOwner?.recordConversation?.(sessionId, sessionResult.sessionId);
    }
    logger.info('ACP session created', {
      sessionId,
      providerSessionId: sessionResult.sessionId,
    });
    return {
      providerSessionId: sessionResult.sessionId,
      outcome: storedId
        ? {
            kind: 'resume_fallback',
            previousProviderSessionId: storedId,
            ...(replacement
              ? { reason: replacement.reason, replacementRevision: replacement.revision }
              : {
                  reason:
                    agentCapabilities.loadSession === true ? 'load_failed' : 'load_unsupported',
                }),
          }
        : { kind: 'new' },
      configOptions: requireSessionConfigOptions(options.provider, 'newSession', sessionResult),
    };
  }

  private async replacementForQueue(
    sessionId: string,
    options: AcpClientOptions,
    capabilities: Record<string, unknown>
  ) {
    if (
      !options.resumeProviderSessionId ||
      options.purpose === 'browse' ||
      options.resumePolicy === 'require_existing'
    ) {
      return null;
    }
    const permission = await this.dataOwner?.checkReplacement?.(
      sessionId,
      options.resumeProviderSessionId
    );
    return permission?.reason === 'requested' || capabilities.loadSession === true
      ? permission
      : null;
  }

  private async tryLoadStoredSession(
    connection: AcpConnection,
    sessionId: string,
    options: AcpClientOptions,
    agentCapabilities: Record<string, unknown>,
    mcpServers: Array<{
      name: string;
      command: string;
      args: string[];
      env: Array<{ name: string; value: string }>;
    }>
  ): Promise<{ providerSessionId: string; configOptions: SessionConfigOption[] } | null> {
    const storedId = options.resumeProviderSessionId;
    if (!(agentCapabilities.loadSession === true && storedId)) {
      return null;
    }

    let loadResult: LoadSessionResponse;
    try {
      loadResult = await connection.loadSession({
        sessionId: toAcpSessionId(options.provider, storedId),
        cwd: options.workingDir,
        mcpServers,
      });
    } catch (error) {
      const missing = isMissingConversation(error, toAcpSessionId(options.provider, storedId));
      const requireExisting =
        missing ||
        options.provider === 'CODEX' ||
        options.resumePolicy === 'require_existing' ||
        isAcpSessionInUseError(error);
      this.logLoadSessionFailure(
        sessionId,
        storedId,
        error,
        options.purpose === 'browse',
        !requireExisting
      );
      if (options.purpose === 'browse') {
        throw new AcpBrowseSessionUnavailableError(
          'Provider failed to restore this session for sub-agent browsing.',
          { cause: error }
        );
      }
      if (
        missing &&
        (options.provider === 'CLAUDE' || options.resumePolicy === 'require_existing')
      ) {
        throw new MissingConversationError(error);
      }
      if (requireExisting) {
        throw createAcpResumeError(options.provider, storedId, error);
      }
      return null;
    }

    logger.info('ACP session resumed via loadSession', {
      sessionId,
      providerSessionId: storedId,
    });
    return {
      providerSessionId: storedId,
      configOptions: requireSessionConfigOptions(options.provider, 'loadSession', loadResult),
    };
  }

  private logLoadSessionFailure(
    sessionId: string,
    storedProviderSessionId: string,
    error: unknown,
    browseOnly: boolean,
    allowFallback: boolean
  ): void {
    const details = getAcpErrorLogDetails(error);
    logger.warn(browseOnly ? 'Browse-only loadSession failed' : 'loadSession failed', {
      sessionId,
      storedProviderSessionId,
      error: details.message,
      ...(details.code !== undefined ? { errorCode: details.code } : {}),
      ...(typeof details.data !== 'undefined' ? { errorData: details.data } : {}),
      ...(!browseOnly && allowFallback ? { fallback: 'newSession' } : {}),
    });
  }
}

/** Stops an adapter and, when given its process group, waits for what it started too. */
export async function cleanupFailedAcpClientCreation(
  child: ChildProcess,
  sessionId: string,
  processGroup?: number
): Promise<void> {
  try {
    await stopAdapter(sessionId, { child, processGroup });
  } catch {
    // Ignore process-kill errors while cleaning up failed initialization.
  }

  logger.warn('Cleaned up ACP subprocess after initialization failure', {
    sessionId,
    pid: child.pid,
  });
}

function registerOwnedGroup(
  handle: AcpProcessHandle,
  owned: boolean,
  options: AcpClientOptions,
  env: NodeJS.ProcessEnv
): void {
  if (!options.ownedProcessGroup) {
    return;
  }
  handle.ownedProcessGroup = owned ? handle.child.pid : undefined;
  handle.eventLifecycleGeneration = options.eventLifecycleGeneration;
  handle.unsupportedProcessOverride = Boolean(
    options.adapterBinaryPath || env.CLAUDE_CODE_EXECUTABLE
  );
}
async function cleanupEventRuntimeFailure(
  { child, processGroup }: { child: ChildProcess; processGroup?: number },
  sessionId: string,
  owned: boolean,
  error: unknown,
  cleanup?: () => Promise<'LOCAL_RUNTIME_GROUP_STOPPED' | 'UNKNOWN'>,
  spawnFailed = false
): Promise<void> {
  if (!owned) {
    return await cleanupFailedAcpClientCreation(child, sessionId, processGroup);
  }
  if (spawnFailed) {
    return;
  }
  if (
    (await (cleanup?.() ??
      stopOwnedRuntimeGroup({
        child,
        ownedProcessGroup: process.platform === 'win32' ? undefined : child.pid,
      }))) !== 'LOCAL_RUNTIME_GROUP_STOPPED'
  ) {
    throw new Error('Event runtime startup cleanup is unconfirmed', { cause: error });
  }
}

function registerOwnedSpawn(
  params: CreateAcpClientParams,
  child: ChildProcess,
  ownsGroup: boolean,
  env: NodeJS.ProcessEnv
) {
  return params.options.ownedProcessGroup
    ? params.onOwnedProcessSpawned?.(
        child,
        ownsGroup ? child.pid : undefined,
        Boolean(params.options.adapterBinaryPath || env.CLAUDE_CODE_EXECUTABLE)
      )
    : undefined;
}

function isDefinitiveSpawnFailure(spawned: boolean, child: ChildProcess): boolean {
  return !spawned && child.pid === undefined;
}
