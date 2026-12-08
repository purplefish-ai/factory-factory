import { randomUUID } from 'node:crypto';
import { interceptorRegistry } from '@/backend/interceptors/registry';
import type { InterceptorContext, ToolEvent } from '@/backend/interceptors/types';
import { createLogger } from '@/backend/services/logger.service';
import {
  AcpEventTranslator,
  type AcpConfigObservationSource,
  type AcpRuntimeEvent,
  type AcpRuntimeEventHandlers,
  type AcpRuntimeManager,
} from '@/backend/services/session/service/acp';
import type { SessionConfigService } from '@/backend/services/session/service/config/session.config.service';
import { toPublicProviderErrorMessage } from '@/backend/services/session/service/errors/session.error-message';
import { acpTraceLogger } from '@/backend/services/session/service/logging/acp-trace-logger.service';
import { sessionFileLogger } from '@/backend/services/session/service/logging/session-file-logger.service';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { slashCommandCacheService } from '@/backend/services/session/service/store/slash-command-cache.service';
import { isWorkspaceScopedCommandName } from '@/backend/services/session/service/store/slash-command-disk-scanner';
import type { AgentMessage, CommandInfo, SessionDeltaEvent } from '@/shared/acp-protocol';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { AcpHookActivity } from './acp-hook-activity';
import { AcpMessageStream } from './acp-message-stream';
import { AcpProviderNotices } from './acp-provider-notices';
import { isReplayExemptSessionUpdate, isTranscriptReplayEvent } from './acp-replay-policy';
import { AcpThoughtBuffer } from './acp-thought-buffer';
import { AcpToolAudit } from './acp-tool-audit';
import { getAcpWorkState } from './session-work-state';
import type { SessionPermissionService } from './session.permission.service';
import { SubagentChangeCoalescer } from './subagent-change-coalescer';
import { SubagentToolEventCollector } from './subagent-tool-events';

const logger = createLogger('session');

type PendingAcpToolCall = {
  toolUseId: string;
  toolName: string;
  toolInput?: Record<string, unknown>;
  acpKind?: string;
  acpLocations?: Array<{ path: string; line?: number | null }>;
  /** Last ACP status reported, kept so an audit can say a call failed. */
  acpStatus?: string;
  /** The tool's input was handed to audit observers; set once per call. */
  auditIntentSent?: boolean;
  /** Set when the call was ended locally without a terminal ACP update. */
  orphanReason?: string;
};

const DEFAULT_TOOL_CALL_TIMEOUT_MS = 3_600_000; // 60 minutes
const DEFAULT_TEXT_FLUSH_INTERVAL_MS = 25;

export type AcpEventProcessorDependencies = {
  runtimeManager: AcpRuntimeManager;
  sessionDomainService: SessionDomainService;
  sessionPermissionService: SessionPermissionService;
  sessionConfigService: SessionConfigService;
  onToolCallTimeout: (sessionId: string, toolUseId: string, toolName: string) => void;
  toolCallTimeoutMs?: number;
  textFlushIntervalMs?: number;
  subagentUpdateIntervalMs?: number;
};

export class AcpEventProcessor {
  private readonly runtimeManager: AcpRuntimeManager;
  private readonly sessionDomainService: SessionDomainService;
  private readonly sessionPermissionService: SessionPermissionService;
  private readonly sessionConfigService: SessionConfigService;
  private readonly acpEventTranslator = new AcpEventTranslator(logger);
  private readonly subagentToolEvents = new SubagentToolEventCollector(
    (sessionId, subagentId, tool) => this.toolAudit.subagentOrphaned(sessionId, subagentId, tool)
  );
  private readonly toolAudit = new AcpToolAudit({
    workspaceId: (sessionId) => this.sessionToWorkspace.get(sessionId),
    workingDir: (sessionId) => this.sessionToWorkingDir.get(sessionId),
    provider: (sessionId) => this.sessionToProvider.get(sessionId),
  });
  private readonly subagentChanges: SubagentChangeCoalescer;
  private readonly thoughts: AcpThoughtBuffer;
  private readonly onToolCallTimeout: (
    sessionId: string,
    toolUseId: string,
    toolName: string
  ) => void;
  private readonly toolCallTimeoutMs: number;
  private readonly messages: AcpMessageStream;
  /** Per-session, per-tool-call timers. Cleared on completion or session teardown. */
  private readonly toolCallTimers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();

  /** Per-session ACP tool calls that have started but not yet been completed by tool_result. */
  readonly pendingAcpToolCalls = new Map<string, Map<string, PendingAcpToolCall>>();
  /**
   * Suppress transcript-mutating ACP replay events for sessions whose transcript was
   * already hydrated from on-disk history during passive load_session.
   */
  readonly suppressAcpReplayForSession = new Set<string>();
  /** Maps sessionId → workspaceId for bridge calls during prompt dispatch */
  readonly sessionToWorkspace = new Map<string, string>();
  /** Maps sessionId → workingDir for interceptor context */
  readonly sessionToWorkingDir = new Map<string, string>();
  /** Maps sessionId → provider for slash command caching */
  private readonly sessionToProvider = new Map<string, 'CLAUDE' | 'CODEX'>();
  private readonly sessionToWorkflow = new Map<string, string>();
  private readonly hooks: AcpHookActivity;
  private readonly providerNotices: AcpProviderNotices;
  /** Maps sessionId → stable key for the currently executing prompt attempt. */
  private readonly activePromptAttemptKeys = new Map<string, string>();
  /**
   * Tool calls already tracked when the current prompt began, e.g. from a provider turn
   * this process did not start. They stay tracked until the prompt is accepted and ends.
   */
  private readonly toolCallsBeforePromptTurn = new Map<string, Set<string>>();

  constructor(options: AcpEventProcessorDependencies) {
    this.runtimeManager = options.runtimeManager;
    this.sessionDomainService = options.sessionDomainService;
    this.hooks = new AcpHookActivity(this.sessionDomainService);
    this.providerNotices = new AcpProviderNotices(this.sessionDomainService);
    this.sessionPermissionService = options.sessionPermissionService;
    this.sessionConfigService = options.sessionConfigService;
    this.onToolCallTimeout = options.onToolCallTimeout;
    this.toolCallTimeoutMs = options.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS;
    const flushIntervalMs = options.textFlushIntervalMs ?? DEFAULT_TEXT_FLUSH_INTERVAL_MS;
    this.messages = new AcpMessageStream(this.sessionDomainService, flushIntervalMs);
    this.thoughts = new AcpThoughtBuffer((sessionId, delta) => {
      const identity = this.sessionDomainService.appendClaudeEvent(sessionId, delta.data);
      this.sessionDomainService.emitDelta(sessionId, { ...delta, ...identity });
    }, flushIntervalMs);
    this.subagentChanges = new SubagentChangeCoalescer(
      (sessionId, subagentId, change) =>
        this.sessionDomainService.emitDelta(sessionId, {
          type: 'subagents_changed',
          sessionId,
          subagentId,
          change,
        }),
      options.subagentUpdateIntervalMs
    );
  }

  createRuntimeEventHandler(
    sessionId: string
  ): Pick<AcpRuntimeEventHandlers, 'permissionBridge' | 'onAcpEvent' | 'consumeReplayEvent'> {
    const permissionBridge = this.sessionPermissionService.createPermissionBridge(
      sessionId,
      this.sessionToWorkflow.get(sessionId)
    );

    return {
      permissionBridge,
      consumeReplayEvent: (sid, event) => {
        const suppress =
          this.suppressAcpReplayForSession.has(sid) && isTranscriptReplayEvent(event);
        if (suppress && event.type === 'acp_session_update') {
          this.acpEventTranslator.translateSessionUpdate(event.update, sid);
        }
        return suppress;
      },
      onAcpEvent: (
        sid: string,
        event: AcpRuntimeEvent,
        configSource?: AcpConfigObservationSource
      ) => {
        if (event.type !== 'acp_session_update') {
          this.handleNonSessionAcpEvent(sid, event);
          return;
        }

        const { update } = event;
        if (
          update.sessionUpdate === 'user_message_chunk' &&
          'content' in update &&
          update.content?.type === 'text' &&
          typeof update.content.text === 'string'
        ) {
          this.handleAcpUserMessageChunk(sid, update.content.text, update.messageId ?? undefined);
          return;
        }
        this.providerNotices.observeUpdate(sid, update);
        this.toolAudit.observeUpdate(sid, update, event.isHistoryReplay);
        const deltas = this.acpEventTranslator.translateSessionUpdate(update, sid);
        if (deltas.length === 0) {
          acpTraceLogger.log(sid, 'translated_delta', {
            sessionUpdate: update.sessionUpdate,
            deltaCount: 0,
          });
        }
        for (const [index, delta] of deltas.entries()) {
          acpTraceLogger.log(sid, 'translated_delta', {
            sessionUpdate: update.sessionUpdate,
            deltaIndex: index,
            delta,
          });
          this.handleAcpDelta(
            sid,
            delta,
            configSource,
            isReplayExemptSessionUpdate(update),
            update.sessionUpdate === 'agent_message_chunk'
              ? (update.messageId ?? undefined)
              : undefined,
            event.isHistoryReplay
          );
        }
      },
    };
  }

  private handleNonSessionAcpEvent(
    sid: string,
    event: Exclude<AcpRuntimeEvent, { type: 'acp_session_update' }>
  ): void {
    this.thoughts.flush(sid);
    if (event.type === 'acp_task_status_changed') {
      // Keep terminal prompt errors visible until an explicit retry starts.
      const runtime = this.sessionDomainService.getRuntimeSnapshot(sid);
      if (runtime.phase === 'error') {
        this.sessionDomainService.setRuntimeSnapshot(sid, {
          ...runtime,
          work: getAcpWorkState(this.runtimeManager.getClient(sid)).work,
          updatedAt: new Date().toISOString(),
        });
        return;
      }
      const { work } = getAcpWorkState(this.runtimeManager.getClient(sid));
      if (event.active || this.runtimeManager.isSessionWorking(sid)) {
        if (work) {
          this.sessionDomainService.markRunning(sid, work);
        } else {
          this.sessionDomainService.markRunning(sid);
        }
      } else if (work) {
        this.sessionDomainService.setRuntimeSnapshot(sid, {
          phase: 'idle',
          processState: 'alive',
          activity: 'IDLE',
          work,
          updatedAt: new Date().toISOString(),
        });
      } else {
        this.sessionDomainService.markIdle(sid, 'alive');
      }
      return;
    }

    if (event.type === 'acp_subagent_tool_update') {
      this.handleSubagentToolUpdate(sid, event);
      return;
    }

    if (event.type === 'acp_subagents_changed') {
      this.subagentChanges.push(sid, event.subagentId, event.change);
      return;
    }

    if (event.type === 'acp_hook_run') {
      this.hooks.observe(sid, event.run);
      return;
    }
    this.sessionPermissionService.handlePermissionRequest(sid, event);
  }

  handleAcpLog(sid: string, payload: Record<string, unknown>): void {
    acpTraceLogger.log(sid, 'raw_acp_event', payload);
    sessionFileLogger.log(sid, 'FROM_CLAUDE_CLI', payload);
  }

  registerSessionContext(
    sessionId: string,
    context: {
      workspaceId: string;
      workingDir: string;
      provider: 'CLAUDE' | 'CODEX';
      workflow?: string;
    }
  ): void {
    this.sessionToWorkspace.set(sessionId, context.workspaceId);
    this.sessionToWorkingDir.set(sessionId, context.workingDir);
    this.sessionToProvider.set(sessionId, context.provider);
    if (context.workflow) {
      this.sessionToWorkflow.set(sessionId, context.workflow);
    }
  }

  setReplaySuppression(sessionId: string, suppress: boolean): void {
    if (suppress) {
      this.suppressAcpReplayForSession.add(sessionId);
      return;
    }
    this.suppressAcpReplayForSession.delete(sessionId);
  }

  clearStreamingState(sessionId: string, reconnect: 'recovered' | 'ended' = 'ended'): void {
    this.providerNotices.resolve(sessionId, reconnect);
    this.thoughts.flush(sessionId);
    this.messages.clear(sessionId);
  }

  clearReplaySuppression(sessionId: string): void {
    this.suppressAcpReplayForSession.delete(sessionId);
  }

  clearSessionContext(sessionId: string): void {
    this.sessionToWorkspace.delete(sessionId);
    this.sessionToWorkingDir.delete(sessionId);
    this.sessionToProvider.delete(sessionId);
    this.sessionToWorkflow.delete(sessionId);
  }

  clearPendingToolCalls(sessionId: string): void {
    this.acpEventTranslator.clearTerminalOutput(sessionId);
    this.subagentToolEvents.clearSession(sessionId);
    this.pendingAcpToolCalls.delete(sessionId);
    this.toolCallsBeforePromptTurn.delete(sessionId);
    this.clearAllToolCallTimers(sessionId);
    this.toolAudit.clearSession(sessionId);
  }

  clearSessionState(sessionId: string): void {
    this.hooks.interrupt(sessionId);
    this.subagentChanges.flushSession(sessionId);
    this.clearStreamingState(sessionId);
    this.clearPendingToolCalls(sessionId);
    this.clearReplaySuppression(sessionId);
    this.clearSessionContext(sessionId);
    this.activePromptAttemptKeys.delete(sessionId);
  }

  beginPromptTurn(sessionId: string): string {
    this.clearStreamingState(sessionId);
    const existingToolCallIds = this.pendingAcpToolCalls.get(sessionId)?.keys();
    this.toolCallsBeforePromptTurn.set(sessionId, new Set(existingToolCallIds));
    const attemptKey = randomUUID();
    this.activePromptAttemptKeys.set(sessionId, attemptKey);
    return attemptKey;
  }

  finishPromptTurn(sessionId: string, stopReason?: string): void {
    if (stopReason === 'end_turn') {
      this.hooks.finishTurn(sessionId);
    } else {
      this.hooks.interrupt(sessionId);
    }
    this.clearStreamingState(sessionId, stopReason === 'end_turn' ? 'recovered' : 'ended');
    this.activePromptAttemptKeys.delete(sessionId);
    for (const toolUseId of this.toolCallsBeforePromptTurn.get(sessionId) ?? []) {
      const pending = this.getPendingToolCall(sessionId, toolUseId);
      if (pending) {
        this.toolAudit.retain(sessionId, pending);
      }
      this.removePendingToolCall(sessionId, toolUseId);
    }
    this.toolCallsBeforePromptTurn.delete(sessionId);
  }

  /**
   * Discards a prompt the provider rejected without starting a turn (for example because
   * another turn is in progress). The running turn keeps its tool-call tracking.
   */
  abandonPromptTurn(sessionId: string, attemptKey: string): boolean {
    if (this.activePromptAttemptKeys.get(sessionId) !== attemptKey) {
      return false;
    }
    this.activePromptAttemptKeys.delete(sessionId);
    this.toolCallsBeforePromptTurn.delete(sessionId);
    return true;
  }

  getWorkspaceId(sessionId: string): string | undefined {
    return this.sessionToWorkspace.get(sessionId);
  }

  getActivePromptAttemptKey(sessionId: string): string | undefined {
    return this.activePromptAttemptKeys.get(sessionId);
  }

  getProvider(sessionId: string): 'CLAUDE' | 'CODEX' | undefined {
    return this.sessionToProvider.get(sessionId);
  }

  /**
   * Handle a single translated ACP delta: persist and emit agent_messages,
   * accumulate text chunks, and forward non-message deltas.
   */
  handleAcpDelta(
    sid: string,
    delta: SessionDeltaEvent,
    configSource?: AcpConfigObservationSource,
    allowDuringReplay = false,
    providerMessageId?: string,
    isHistoryReplay = false
  ): void {
    this.maybeLiftReplaySuppression(sid);

    if (
      this.suppressAcpReplayForSession.has(sid) &&
      !allowDuringReplay &&
      delta.type !== 'config_options_update' &&
      delta.type !== 'slash_commands'
    ) {
      return;
    }

    // Thought chunks merge per interval; anything else flushes them first to keep order.
    if (this.thoughts.push(sid, delta)) {
      this.messages.interrupt(sid);
      return;
    }
    this.thoughts.flush(sid);

    if (delta.type === 'compact_boundary') {
      // Use the transcript message path so reconnect/replay retains the same ordered marker.
      // Emitting only this canonical message also avoids a duplicate live UI boundary.
      this.handleAcpDelta(sid, {
        type: 'agent_message',
        data: { type: 'system', subtype: 'compact_boundary' },
      });
      return;
    }

    if (!isHistoryReplay) {
      this.trackPendingAcpToolCalls(sid, delta);
    }

    // When configOptions change mid-session, sync the handle and re-emit capabilities
    if (delta.type === 'config_options_update') {
      const acpHandle = this.runtimeManager.getClient(sid) ?? configSource?.handle;
      if (acpHandle) {
        const { configOptions } = delta as { configOptions: unknown[] };
        this.sessionConfigService.applyConfigOptionsUpdateDelta(
          sid,
          acpHandle,
          configOptions as SessionConfigOption[],
          configSource?.isCurrent
        );
        return;
      }
    }

    if (delta.type !== 'agent_message') {
      if (delta.type === 'slash_commands') {
        this.cacheSlashCommandsFromDelta(sid, delta);
      }
      this.sessionDomainService.emitDelta(sid, delta);
      return;
    }

    this.handleAcpMessage(sid, delta, providerMessageId);
  }

  private handleAcpMessage(
    sid: string,
    delta: Extract<SessionDeltaEvent, { type: 'agent_message' }>,
    providerMessageId?: string
  ): void {
    const { data } = delta;
    const safeData = data.type === 'error' ? this.handlePromptProviderError(data) : data;

    // Text chunks: accumulate into single message, reuse same order
    // so the frontend upserts rather than inserting a new bubble per chunk.
    if (safeData.type === 'assistant') {
      this.messages.appendAssistant(sid, safeData, providerMessageId);
      return;
    }
    this.messages.interrupt(sid);
    if (safeData.type === 'session_notice') {
      this.providerNotices.record(
        sid,
        { ...safeData.notice, provider: this.getProvider(sid) },
        this.activePromptAttemptKeys.has(sid) && !this.suppressAcpReplayForSession.has(sid)
      );
      return;
    }

    // Persist to transcript + allocate order in one step
    const identity = this.sessionDomainService.appendClaudeEvent(sid, safeData);
    const { replacement, ...messageIdentity } = identity;
    this.sessionDomainService.emitDelta(sid, {
      ...delta,
      data: replacement ?? safeData,
      ...messageIdentity,
    });
  }

  finalizeOrphanedToolCalls(sid: string, reason: string): void {
    const pendingById = this.pendingAcpToolCalls.get(sid);
    if (!pendingById || pendingById.size === 0) {
      this.pendingAcpToolCalls.delete(sid);
      return;
    }

    const toolUseIds = [...pendingById.keys()];
    logger.warn('Finalizing orphaned ACP tool calls without terminal status', {
      sessionId: sid,
      reason,
      count: toolUseIds.length,
      toolUseIds,
    });

    for (const pending of pendingById.values()) {
      pending.orphanReason = reason;
      pending.acpStatus = 'failed';
      // Reported here, not only through the deltas below: replay suppression
      // drops those, and a call whose input was reported needs an outcome.
      this.toolAudit.completed(
        sid,
        pending.toolUseId,
        true,
        () => `Tool call did not receive a terminal ACP update (${reason}).`,
        pending
      );
      const syntheticProgress = {
        type: 'tool_progress',
        tool_use_id: pending.toolUseId,
        tool_name: pending.toolName,
        acpStatus: 'failed',
        elapsed_time_seconds: 0,
        ...(pending.acpKind ? { acpKind: pending.acpKind } : {}),
        ...(pending.acpLocations ? { acpLocations: pending.acpLocations } : {}),
      } satisfies SessionDeltaEvent;
      this.handleAcpDelta(sid, syntheticProgress);

      const syntheticResult = {
        type: 'agent_message',
        data: {
          type: 'user',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: pending.toolUseId,
                content: `Tool call did not receive a terminal ACP update (${reason}). Marked as failed locally.`,
                is_error: true,
              },
            ],
          },
        },
      } satisfies SessionDeltaEvent;
      this.handleAcpDelta(sid, syntheticResult);

      acpTraceLogger.log(sid, 'translated_delta', {
        sessionUpdate: 'synthetic_orphan_tool_call',
        delta: syntheticProgress,
      });
      acpTraceLogger.log(sid, 'translated_delta', {
        sessionUpdate: 'synthetic_orphan_tool_call',
        delta: syntheticResult,
      });
    }

    this.pendingAcpToolCalls.delete(sid);
  }

  /**
   * ACP can emit user_message_chunk during both replay (idle) and live sends (working).
   * Live sends are already committed by our send pipeline, so only inject replay chunks.
   */
  private handleAcpUserMessageChunk(sid: string, text: string, providerId?: string): void {
    this.thoughts.flush(sid);
    this.maybeLiftReplaySuppression(sid);
    if (this.suppressAcpReplayForSession.has(sid) || this.runtimeManager.isSessionWorking(sid)) {
      return;
    }
    this.messages.appendUser(sid, text, providerId);
  }

  private cacheSlashCommandsFromDelta(sid: string, delta: SessionDeltaEvent): void {
    const commands = (delta as { slashCommands?: CommandInfo[] }).slashCommands;
    const provider = this.sessionToProvider.get(sid);
    if (provider !== 'CLAUDE' || !commands) {
      return;
    }

    const cacheableCommands = this.getCacheableSlashCommands(provider, commands);
    slashCommandCacheService
      .setCachedCommands(provider, cacheableCommands)
      .catch((err: unknown) => {
        logger.warn('Failed to cache slash commands', { error: err });
      });
  }

  private getCacheableSlashCommands(
    provider: 'CLAUDE' | 'CODEX',
    commands: CommandInfo[]
  ): CommandInfo[] {
    if (provider !== 'CLAUDE') {
      return commands;
    }

    return commands.filter((command) => !isWorkspaceScopedCommandName(command.name));
  }

  private trackPendingAcpToolCalls(sid: string, delta: SessionDeltaEvent): void {
    if (delta.type === 'agent_message') {
      this.trackPendingFromAgentMessage(sid, (delta as { data: AgentMessage }).data);
      return;
    }

    if (delta.type === 'tool_progress') {
      this.trackPendingFromToolProgress(
        sid,
        delta as {
          tool_use_id?: string;
          tool_name?: string;
          acpStatus?: string;
          acpKind?: string;
          acpLocations?: Array<{ path: string; line?: number | null }>;
        }
      );
    }
  }

  private trackPendingFromAgentMessage(sid: string, data: AgentMessage): void {
    if (data.type === 'stream_event') {
      this.trackPendingFromToolUseStreamEvent(sid, data);
    }

    if (data.type !== 'user') {
      return;
    }

    this.clearPendingFromToolResultMessage(sid, data);
  }

  private trackPendingFromToolUseStreamEvent(sid: string, data: AgentMessage): void {
    const streamEvent = (
      data as {
        event?: {
          type?: string;
          content_block?: { type?: string; id?: unknown; name?: unknown; input?: unknown };
        };
      }
    ).event;
    const contentBlock = streamEvent?.content_block;
    const isToolUse =
      streamEvent?.type === 'content_block_start' && contentBlock?.type === 'tool_use';
    if (!isToolUse) {
      return;
    }
    const toolUseId = typeof contentBlock?.id === 'string' ? contentBlock.id : null;
    if (!toolUseId) {
      return;
    }
    const toolName = typeof contentBlock?.name === 'string' ? contentBlock.name : 'ACP Tool';
    const toolInput = this.normalizeToolInput(contentBlock?.input);
    const existing = this.getPendingToolCall(sid, toolUseId);
    this.upsertPendingToolCall(sid, toolUseId, { toolName, toolInput });
    if (!existing) {
      this.notifyInterceptorToolStart(sid, {
        toolUseId,
        toolName,
        toolInput: toolInput ?? {},
      });
    }
  }

  private clearPendingFromToolResultMessage(sid: string, data: AgentMessage): void {
    if (data.type !== 'user') {
      return;
    }
    const content = data.message?.content;
    if (!Array.isArray(content)) {
      return;
    }
    for (const item of content) {
      if (item.type === 'tool_result') {
        const pending = this.getPendingToolCall(sid, item.tool_use_id);
        this.notifyInterceptorToolComplete(
          sid,
          item.tool_use_id,
          item.content,
          item.is_error === true,
          pending
        );
        this.removePendingToolCall(sid, item.tool_use_id);
      }
    }
  }

  private trackPendingFromToolProgress(
    sid: string,
    progress: {
      tool_use_id?: string;
      tool_name?: string;
      acpStatus?: string;
      acpKind?: string;
      acpLocations?: Array<{ path: string; line?: number | null }>;
    }
  ): void {
    if (!progress.tool_use_id) {
      return;
    }
    // Keep pending metadata so tool_result can carry consistent context, but stop
    // timeout enforcement as soon as ACP reports a terminal status. This avoids
    // timing out a completed tool when tool_result is delayed or missing.
    const isTerminalStatus = this.isTerminalToolStatus(progress.acpStatus);
    if (isTerminalStatus) {
      this.clearToolCallTimer(sid, progress.tool_use_id);
    }

    // ACP translator can emit terminal tool_progress before tool_result in the
    // same batch, so we still keep pending metadata until tool_result arrives.
    const existing = this.getPendingToolCall(sid, progress.tool_use_id);
    // Updates without a title keep the name reported when the tool started.
    this.upsertPendingToolCall(sid, progress.tool_use_id, {
      toolName: progress.tool_name,
      acpKind: progress.acpKind,
      acpLocations: progress.acpLocations,
      acpStatus: progress.acpStatus,
    });
    if (!existing) {
      this.notifyInterceptorToolStart(sid, {
        toolUseId: progress.tool_use_id,
        toolName: progress.tool_name ?? 'ACP Tool',
        toolInput: {},
        skipTimeout: isTerminalStatus,
      });
    }
  }

  private upsertPendingToolCall(
    sid: string,
    toolUseId: string,
    update: Partial<
      Pick<PendingAcpToolCall, 'toolName' | 'toolInput' | 'acpKind' | 'acpLocations' | 'acpStatus'>
    >
  ): void {
    const pendingById = this.pendingAcpToolCalls.get(sid) ?? new Map<string, PendingAcpToolCall>();
    const existing = pendingById.get(toolUseId);
    const merged: PendingAcpToolCall = {
      ...existing,
      toolUseId,
      toolName: update.toolName || existing?.toolName || 'ACP Tool',
      toolInput: update.toolInput ?? existing?.toolInput,
      acpKind: update.acpKind ?? existing?.acpKind,
      acpLocations: update.acpLocations ?? existing?.acpLocations,
      acpStatus: update.acpStatus ?? existing?.acpStatus,
    };
    pendingById.set(toolUseId, merged);
    this.pendingAcpToolCalls.set(sid, pendingById);
    this.toolAudit.intent(sid, merged);
  }

  private handleSubagentToolUpdate(
    sid: string,
    event: Extract<AcpRuntimeEvent, { type: 'acp_subagent_tool_update' }>
  ): void {
    // The native session tracker emits only live child tools, including while
    // a resumed parent is idle and still suppresses its own transcript.
    const toolEvent = this.subagentToolEvents.collect(sid, event);
    if (!toolEvent) {
      return;
    }
    this.toolAudit.subagentCompleted(sid, event.subagentId, toolEvent);
    const context = this.getInterceptorContext(sid);
    acpTraceLogger.log(sid, 'translated_delta', {
      subagentId: event.subagentId,
      toolCallId: toolEvent.toolUseId,
      outcome: context ? 'forwarded_to_interceptors' : 'missing_session_context',
    });
    if (context) {
      interceptorRegistry.notifyToolComplete(toolEvent, {
        ...context,
        subagentId: event.subagentId,
        timestamp:
          toolEvent.startedAt && event.prCreateObservation
            ? event.prCreateObservation.timestamp
            : context.timestamp,
      });
    }
  }

  private getPendingToolCall(sid: string, toolUseId: string): PendingAcpToolCall | undefined {
    return this.pendingAcpToolCalls.get(sid)?.get(toolUseId);
  }

  private removePendingToolCall(sid: string, toolUseId: string): void {
    const pendingById = this.pendingAcpToolCalls.get(sid);
    if (!pendingById) {
      return;
    }
    pendingById.delete(toolUseId);
    if (pendingById.size === 0) {
      this.pendingAcpToolCalls.delete(sid);
    }
  }

  private normalizeToolInput(input: unknown): Record<string, unknown> | undefined {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      return undefined;
    }
    return input as Record<string, unknown>;
  }

  private isTerminalToolStatus(status: string | undefined): boolean {
    return status === 'completed' || status === 'failed';
  }

  private extractToolResultText(content: unknown): string {
    if (typeof content === 'string') {
      return content;
    }

    if (Array.isArray(content)) {
      return content
        .flatMap((item) => {
          if (
            typeof item === 'object' &&
            item !== null &&
            (item as { type?: unknown }).type === 'text' &&
            typeof (item as { text?: unknown }).text === 'string'
          ) {
            return [(item as { text: string }).text];
          }
          return [];
        })
        .join('\n');
    }

    if (content === undefined || content === null) {
      return '';
    }

    try {
      return JSON.stringify(content);
    } catch {
      return String(content);
    }
  }

  private getInterceptorContext(sessionId: string): InterceptorContext | null {
    const workspaceId = this.sessionToWorkspace.get(sessionId);
    const workingDir = this.sessionToWorkingDir.get(sessionId);
    if (!(workspaceId && workingDir)) {
      return null;
    }

    return {
      sessionId,
      workspaceId,
      workingDir,
      timestamp: new Date(),
    };
  }

  private notifyInterceptorToolStart(
    sessionId: string,
    tool: Pick<PendingAcpToolCall, 'toolUseId' | 'toolName'> & {
      toolInput: Record<string, unknown>;
      skipTimeout?: boolean;
    }
  ): void {
    if (!(tool.skipTimeout || this.shouldSkipToolTimeout(tool.toolName, tool.toolInput))) {
      this.startToolCallTimer(sessionId, tool.toolUseId, tool.toolName);
    }

    const context = this.getInterceptorContext(sessionId);
    if (!context) {
      return;
    }

    const event: ToolEvent = {
      toolUseId: tool.toolUseId,
      toolName: tool.toolName,
      input: tool.toolInput,
    };
    interceptorRegistry.notifyToolStart(event, context);
  }

  private shouldSkipToolTimeout(toolName: string, toolInput: Record<string, unknown>): boolean {
    const normalizedToolName = this.normalizeIdentifier(toolName);
    if (
      normalizedToolName === 'askuserquestion' ||
      normalizedToolName === 'requestuserinput' ||
      normalizedToolName === 'itemtoolrequestuserinput' ||
      normalizedToolName === 'exitplanmode'
    ) {
      return true;
    }

    if (Array.isArray(toolInput.questions)) {
      return true;
    }

    const inputType = toolInput.type;
    if (typeof inputType === 'string' && this.normalizeIdentifier(inputType) === 'exitplanmode') {
      return true;
    }

    return false;
  }

  private normalizeIdentifier(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  private notifyInterceptorToolComplete(
    sessionId: string,
    toolUseId: string,
    content: unknown,
    isError: boolean,
    pending: PendingAcpToolCall | undefined
  ): void {
    this.clearToolCallTimer(sessionId, toolUseId);
    this.toolAudit.completed(
      sessionId,
      toolUseId,
      isError,
      () => this.extractToolResultText(content),
      pending
    );

    const context = this.getInterceptorContext(sessionId);
    if (!context) {
      return;
    }

    const event: ToolEvent = {
      toolUseId,
      toolName: pending?.toolName ?? 'ACP Tool',
      input: pending?.toolInput ?? {},
      output: {
        content: this.extractToolResultText(content),
        isError,
      },
    };
    interceptorRegistry.notifyToolComplete(event, context);
  }

  private maybeLiftReplaySuppression(sessionId: string): void {
    if (!this.suppressAcpReplayForSession.has(sessionId)) {
      return;
    }
    if (!this.runtimeManager.isSessionPromptInFlight(sessionId)) {
      return;
    }
    this.suppressAcpReplayForSession.delete(sessionId);
  }

  private handlePromptProviderError(data: AgentMessage): AgentMessage {
    const message = toPublicProviderErrorMessage(
      data.error ?? new Error('The provider returned an error.')
    );
    return { type: 'error', error: message };
  }

  private startToolCallTimer(sid: string, toolUseId: string, toolName: string): void {
    let sessionTimers = this.toolCallTimers.get(sid);
    if (!sessionTimers) {
      sessionTimers = new Map();
      this.toolCallTimers.set(sid, sessionTimers);
    }
    // Clear any pre-existing timer for this toolUseId (defensive)
    const existing = sessionTimers.get(toolUseId);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.toolCallTimers.get(sid)?.delete(toolUseId);
      logger.warn('Tool call timed out', {
        sessionId: sid,
        toolUseId,
        toolName,
        timeoutMs: this.toolCallTimeoutMs,
      });
      this.onToolCallTimeout(sid, toolUseId, toolName);
    }, this.toolCallTimeoutMs);
    timer.unref();
    sessionTimers.set(toolUseId, timer);
  }

  private clearToolCallTimer(sid: string, toolUseId: string): void {
    const sessionTimers = this.toolCallTimers.get(sid);
    if (!sessionTimers) {
      return;
    }
    const timer = sessionTimers.get(toolUseId);
    if (timer) {
      clearTimeout(timer);
      sessionTimers.delete(toolUseId);
    }
    if (sessionTimers.size === 0) {
      this.toolCallTimers.delete(sid);
    }
  }

  private clearAllToolCallTimers(sid: string): void {
    const sessionTimers = this.toolCallTimers.get(sid);
    if (!sessionTimers) {
      return;
    }
    for (const timer of sessionTimers.values()) {
      clearTimeout(timer);
    }
    this.toolCallTimers.delete(sid);
  }
}
