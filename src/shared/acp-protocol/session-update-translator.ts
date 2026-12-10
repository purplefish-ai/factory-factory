import { z } from 'zod';
import type { SessionUpdate } from '@/shared/acp-protocol/sdk-types';
import { PendingToolOutput } from './pending-tool-output';
import type { SessionDeltaEvent, ToolResultContentValue } from './protocol';
import { ProviderSessionNoticeSchema } from './protocol/provider-session-notice';
import type { SubagentTranscriptUpdate } from './subagents';
import { acpPlanOperationSchema } from './task-plan';

export type AcpTranslationLogger = {
  warn(message: string, details?: unknown): void;
};

type ContextCompactionUpdate = {
  sessionUpdate: 'context_compaction';
  [key: string]: unknown;
};

// Compatibility shim until ACP SDK adds `context_compaction` to SessionUpdate.
export type TranslatableSessionUpdate =
  | SessionUpdate
  | SubagentTranscriptUpdate
  | ContextCompactionUpdate;

export type AcpTranslatedDelta = SessionDeltaEvent & Record<string, unknown>;

const sessionNoticeSchema = z.object({
  _meta: z.object({
    jetbrains: z.object({
      air: z.object({
        sessionFailure: ProviderSessionNoticeSchema.pick({
          id: true,
          revision: true,
          category: true,
          title: true,
          details: true,
        }).extend({ severity: z.literal('warning') }),
      }),
    }),
  }),
});

const MAX_TERMINAL_OUTPUT_CHARS = 256 * 1024;
const MAX_BUFFERED_TERMINAL_TOOLS = 64;
const MAX_TERMINALS_PER_TOOL = 16;
const MAX_TRACKED_TOOL_CALLS = 1024;
const toolInputSchema = z.record(z.string(), z.unknown());
const terminalOutputSchema = z.object({ data: z.string(), terminal_id: z.string().min(1) });
const acpImageBlockSchema = z.object({
  type: z.literal('image'),
  data: z.string().min(1),
  mimeType: z.string().min(1),
});
const terminalReferenceSchema = z.object({
  type: z.literal('terminal'),
  terminalId: z.string().min(1),
});
type TerminalOutputState = { sessionId: string; text: string; terminalIds: Set<string> };

/**
 * Maps ACP SessionUpdate variants to FF deltas, retaining bounded pending tool output.
 *
 * Modeled on CodexEventTranslator. Each ACP session update type is mapped to the
 * appropriate FF delta event type(s) that the frontend already knows how to render.
 *
 * Error handling: Never throws. Malformed or missing data produces a warning log
 * and returns an empty array, so one bad event does not break the pipeline.
 */
export class AcpEventTranslator {
  private readonly terminalOutput = new Map<string, TerminalOutputState>();
  private readonly pendingOutput = new PendingToolOutput();
  private readonly toolNames = new Map<string, { sessionId: string; name: string }>();
  // Retain replay identities until clearTerminalOutput tears down their session.
  private readonly compactions = new Map<string, { sessionId: string; status: string }>();

  constructor(private readonly logger: AcpTranslationLogger) {}

  translateSessionUpdate(update: TranslatableSessionUpdate, sessionId = ''): SessionDeltaEvent[] {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        return this.translateAgentMessageChunk(update);

      case 'agent_thought_chunk':
        return this.translateAgentThoughtChunk(update);

      case 'tool_call':
        this.captureTerminalOutput(update, sessionId, true);
        return this.translateToolCall(update, sessionId);

      case 'tool_call_update':
        this.captureTerminalOutput(update, sessionId);
        return this.translateToolCallUpdate(update, sessionId);

      case 'plan':
        return this.translatePlan(update);

      case 'plan_update':
      case 'plan_removed': {
        const operation = acpPlanOperationSchema.safeParse(update);
        if (!operation.success) {
          this.logger.warn('Invalid ACP plan operation', {
            sessionUpdate: update.sessionUpdate,
            issueCodes: [...new Set(operation.error.issues.map(({ code }) => code))],
          });
          return [];
        }
        return [{ type: 'acp_plan_operation', operation: operation.data }];
      }

      case 'available_commands_update':
        return this.translateAvailableCommands(update);

      case 'usage_update':
        return this.translateUsageUpdate(update);

      case 'config_option_update':
        return this.translateConfigOptionUpdate(update);

      case 'compaction_update':
        return this.translateCompactionUpdate(update, sessionId);

      case 'compaction_summary_chunk':
        // Retained model context is intentionally represented by the concise boundary.
        return this.translateCompactionUpdate({ ...update, status: 'in_progress' }, sessionId);

      case 'context_compaction':
        return this.translateContextCompactionUpdate(update);

      case 'session_info_update':
        return this.translateSessionNotice(update);

      // Not yet translated -- log-only
      case 'current_mode_update':
      case 'user_message_chunk':
        return [];

      default:
        this.logger.warn('Unknown ACP session update type', {
          sessionUpdate: this.readSessionUpdateType(update),
        });
        return [];
    }
  }

  clearTerminalOutput(sessionId: string): void {
    this.pendingOutput.clearSession(sessionId);
    for (const [key, tool] of this.toolNames) {
      if (tool.sessionId === sessionId) {
        this.toolNames.delete(key);
      }
    }
    for (const [key, state] of this.compactions) {
      if (state.sessionId === sessionId) {
        this.compactions.delete(key);
      }
    }
    for (const [key, output] of this.terminalOutput) {
      if (output.sessionId === sessionId) {
        this.terminalOutput.delete(key);
      }
    }
  }

  private translateSessionNotice(update: unknown): AcpTranslatedDelta[] {
    const parsed = sessionNoticeSchema.safeParse(update);
    if (!parsed.success) {
      return [];
    }
    const notice = parsed.data._meta.jetbrains.air.sessionFailure;
    return [{ type: 'agent_message', data: { type: 'session_notice', notice } }];
  }

  private captureTerminalOutput(
    update: { toolCallId: string; _meta?: unknown; content?: unknown },
    sessionId: string,
    reset = false
  ): void {
    const key = JSON.stringify([sessionId, update.toolCallId]);
    if (reset) {
      this.terminalOutput.delete(key);
    }
    const state = this.terminalOutput.get(key) ?? {
      sessionId,
      text: '',
      terminalIds: new Set<string>(),
    };
    let changed = this.registerTerminalReferences(state, update.content);
    const meta = this.getObject(update._meta);
    const parsed = terminalOutputSchema.safeParse(
      meta?.terminal_output_delta ?? meta?.terminal_output
    );
    if (
      parsed.success &&
      (parsed.data.terminal_id === update.toolCallId ||
        state.terminalIds.has(parsed.data.terminal_id))
    ) {
      const previous = meta?.terminal_output_delta != null ? state.text : '';
      state.text = `${previous}${parsed.data.data.slice(-MAX_TERMINAL_OUTPUT_CHARS)}`;
      // Trim with hysteresis so small deltas do not copy the whole retained tail every time.
      if (state.text.length > 2 * MAX_TERMINAL_OUTPUT_CHARS) {
        state.text = state.text.slice(-MAX_TERMINAL_OUTPUT_CHARS);
      }
      changed = true;
    }
    if (!changed) {
      return;
    }
    this.terminalOutput.delete(key);
    this.terminalOutput.set(key, state);
    if (this.terminalOutput.size > MAX_BUFFERED_TERMINAL_TOOLS) {
      const oldest = this.terminalOutput.keys().next().value;
      if (oldest !== undefined) {
        this.terminalOutput.delete(oldest);
      }
    }
  }

  private registerTerminalReferences(state: TerminalOutputState, content: unknown): boolean {
    if (!Array.isArray(content)) {
      return false;
    }
    const count = state.terminalIds.size;
    for (const item of content) {
      if (state.terminalIds.size >= MAX_TERMINALS_PER_TOOL) {
        break;
      }
      const parsed = terminalReferenceSchema.safeParse(item);
      if (parsed.success) {
        state.terminalIds.add(parsed.data.terminalId);
      }
    }
    return state.terminalIds.size !== count;
  }

  private translateAgentMessageChunk(
    update: Extract<TranslatableSessionUpdate, { sessionUpdate: 'agent_message_chunk' }>
  ): AcpTranslatedDelta[] {
    const text = this.extractTextChunkContent(update, 'agent_message_chunk');
    if (text === null) {
      return [];
    }

    return [
      {
        type: 'agent_message',
        data: {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text }],
          },
        },
      },
    ];
  }

  private translateAgentThoughtChunk(
    update: Extract<TranslatableSessionUpdate, { sessionUpdate: 'agent_thought_chunk' }>
  ): AcpTranslatedDelta[] {
    const text = this.extractTextChunkContent(update, 'agent_thought_chunk');
    if (text === null) {
      return [];
    }

    return [
      {
        type: 'agent_message',
        data: {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'thinking_delta', thinking: text },
          },
        },
      },
    ];
  }

  private translateToolCall(
    update: Extract<TranslatableSessionUpdate, { sessionUpdate: 'tool_call' }>,
    sessionId: string
  ): AcpTranslatedDelta[] {
    if (!(update.toolCallId && update.title)) {
      this.logger.warn('tool_call: missing toolCallId or title', {
        toolCallId: update.toolCallId,
        title: update.title,
      });
      return [];
    }

    // Prefer _meta.claudeCode.toolName (the actual tool name) over title
    // (display label that may be generic like "Terminal" or a formatted command string).
    const meta = (update as Record<string, unknown>)._meta as
      | { claudeCode?: { toolName?: string } }
      | undefined;
    const toolName = meta?.claudeCode?.toolName ?? update.title;
    const key = JSON.stringify([sessionId, update.toolCallId]);
    this.pendingOutput.take(key);
    this.toolNames.delete(key);
    this.toolNames.set(key, { sessionId, name: toolName });
    if (this.toolNames.size > MAX_TRACKED_TOOL_CALLS) {
      const oldest = this.toolNames.keys().next().value;
      if (oldest !== undefined) {
        this.toolNames.delete(oldest);
      }
    }
    const input = toolInputSchema.safeParse(update.rawInput);
    const events: AcpTranslatedDelta[] = [
      this.createToolUseEvent(update.toolCallId, toolName, input.success ? input.data : {}),
    ];

    const toolProgress: Record<string, unknown> = {
      type: 'tool_progress',
      tool_use_id: update.toolCallId,
      tool_name: toolName,
      acpLocations: update.locations ?? [],
      acpKind: update.kind ?? undefined,
      acpStatus: update.status ?? undefined,
    };
    if (this.isTerminalToolStatus(update.status)) {
      toolProgress.elapsed_time_seconds = 0;
    }
    events.push(toolProgress as AcpTranslatedDelta);

    // Some adapters emit one-shot terminal tool_call events without a follow-up tool_call_update.
    // Emit tool_result here so UI tool cards don't remain stuck in pending state.
    this.applyToolResultUpdate(events, update, sessionId);

    return events;
  }

  private createToolUseEvent(
    toolCallId: string,
    name: string,
    input: Record<string, unknown>
  ): AcpTranslatedDelta {
    return {
      type: 'agent_message',
      data: {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: toolCallId,
            name,
            input,
          },
        },
      },
    };
  }

  private translateToolCallUpdate(
    update: Extract<TranslatableSessionUpdate, { sessionUpdate: 'tool_call_update' }>,
    sessionId: string
  ): AcpTranslatedDelta[] {
    if (!update.toolCallId) {
      this.logger.warn('tool_call_update: missing toolCallId', { update });
      return [];
    }

    const event: Record<string, unknown> = {
      type: 'tool_progress',
      tool_use_id: update.toolCallId,
      tool_name: update.title ?? undefined,
      acpStatus: update.status ?? undefined,
      acpKind: update.kind ?? undefined,
      acpLocations: update.locations ?? [],
      acpContent: update.content ?? undefined,
    };

    // Signal completion to existing tool progress tracking
    if (this.isTerminalToolStatus(update.status)) {
      event.elapsed_time_seconds = 0;
    }

    const events: AcpTranslatedDelta[] = [];
    const tool = this.toolNames.get(JSON.stringify([sessionId, update.toolCallId]));
    const input = toolInputSchema.safeParse(update.rawInput);
    if (tool && input.success) {
      // rawInput is a whole replacement, not a JSON fragment. Reuse the tool
      // start so the transcript store upserts its original order for live/replay.
      events.push(this.createToolUseEvent(update.toolCallId, tool.name, input.data));
    }
    events.push(event as AcpTranslatedDelta);

    // Emit tool_result so the frontend can pair it with the tool_use (transitions pending → success/error)
    this.applyToolResultUpdate(events, update, sessionId);

    return events;
  }

  private translatePlan(
    update: Extract<TranslatableSessionUpdate, { sessionUpdate: 'plan' }>
  ): AcpTranslatedDelta[] {
    return [
      {
        type: 'task_notification',
        message: JSON.stringify({
          type: 'acp_plan',
          entries: update.entries ?? [],
        }),
      },
    ];
  }

  private translateAvailableCommands(
    update: Extract<SessionUpdate, { sessionUpdate: 'available_commands_update' }>
  ): AcpTranslatedDelta[] {
    const slashCommands = (update.availableCommands ?? []).map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
      argumentHint: cmd.input?.hint,
    }));

    return [
      {
        type: 'slash_commands',
        slashCommands,
      },
    ];
  }

  private formatToolContent(content: unknown): ToolResultContentValue {
    // Preserve structured screenshots in both progress snapshots and immediate results.
    return this.extractToolResultItems(content) ?? this.extractContentText(content);
  }

  private createTerminalToolResultEvent(params: {
    toolCallId: string;
    status: 'completed' | 'failed';
    content: ToolResultContentValue;
  }): AcpTranslatedDelta {
    return {
      type: 'agent_message',
      data: {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: params.toolCallId,
              content: params.content,
              ...(params.status === 'failed' ? { is_error: true } : {}),
            },
          ],
        },
      },
    };
  }

  private applyToolResultUpdate(
    events: AcpTranslatedDelta[],
    update: {
      toolCallId: string;
      status?: unknown;
      content?: unknown;
      rawOutput?: unknown;
    },
    sessionId: string
  ): void {
    const key = JSON.stringify([sessionId, update.toolCallId]);
    if (!this.isTerminalToolStatus(update.status)) {
      if (update.content != null || update.rawOutput != null) {
        this.pendingOutput.patch(key, sessionId, {
          content: update.content == null ? undefined : this.formatToolContent(update.content),
          rawOutput:
            update.rawOutput == null ? undefined : this.extractContentText(update.rawOutput),
        });
      }
      return;
    }

    const previous = this.pendingOutput.take(key);
    const terminalOutput = this.terminalOutput.get(key)?.text.slice(-MAX_TERMINAL_OUTPUT_CHARS);
    this.toolNames.delete(key);
    this.terminalOutput.delete(key);
    events.push(
      this.createTerminalToolResultEvent({
        toolCallId: update.toolCallId,
        status: update.status,
        content: this.resolveToolResultContent(update, previous, terminalOutput),
      })
    );
  }

  private resolveToolResultContent(
    update: { content?: unknown; rawOutput?: unknown },
    previous: { content?: ToolResultContentValue; rawOutput?: string } | undefined,
    terminalOutput: string | undefined
  ): ToolResultContentValue {
    const content =
      update.content == null ? previous?.content : this.formatToolContent(update.content);
    if (content?.length) {
      return content;
    }
    if (terminalOutput) {
      return terminalOutput;
    }
    return update.rawOutput == null
      ? (previous?.rawOutput ?? '')
      : this.extractContentText(update.rawOutput);
  }

  private extractTextChunkContent(
    update: { content?: { type?: string; text?: string } | null },
    updateType: 'agent_message_chunk' | 'agent_thought_chunk'
  ): string | null {
    if (!update.content) {
      this.logger.warn(`${updateType}: missing content`, { update });
      return null;
    }

    if (update.content.type !== 'text' || typeof update.content.text !== 'string') {
      this.logger.warn(`${updateType}: non-text content type, skipping`, {
        contentType: update.content.type,
      });
      return null;
    }

    return update.content.text;
  }

  private extractToolResultItems(content: unknown): Exclude<ToolResultContentValue, string> | null {
    if (!Array.isArray(content)) {
      return null;
    }
    const items: Exclude<ToolResultContentValue, string> = [];
    let hasImage = false;
    for (const entry of content) {
      const block = this.getObject(entry);
      const inner = block?.type === 'content' ? block.content : entry;
      const image = acpImageBlockSchema.safeParse(inner);
      if (image.success) {
        hasImage = true;
        items.push({
          type: 'image',
          source: { type: 'base64', data: image.data.data, media_type: image.data.mimeType },
        });
        continue;
      }
      const text = this.getObject(inner);
      if (text?.type === 'text' && typeof text.text === 'string' && text.text.length > 0) {
        items.push({ type: 'text', text: text.text });
      }
    }
    return hasImage ? items : null;
  }

  private extractContentText(content: unknown): string {
    if (!content) {
      return '';
    }
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content
        .map((entry) => {
          if (!entry || typeof entry !== 'object') {
            return '';
          }
          const block = entry as { type?: unknown; text?: unknown; content?: unknown };
          if (block.type === 'text' && typeof block.text === 'string') {
            return block.text;
          }
          if (block.type === 'content') {
            return this.extractContentText(block.content);
          }
          return '';
        })
        .filter((text) => text.length > 0)
        .join('\n');
    }
    if (typeof content === 'object') {
      const block = content as { type?: unknown; text?: unknown; content?: unknown };
      if (block.type === 'text' && typeof block.text === 'string') {
        return block.text;
      }
      if (block.type === 'content') {
        return this.extractContentText(block.content);
      }
    }
    return JSON.stringify(content);
  }

  private isTerminalToolStatus(status: unknown): status is 'completed' | 'failed' {
    return status === 'completed' || status === 'failed';
  }

  private translateConfigOptionUpdate(
    update: Extract<SessionUpdate, { sessionUpdate: 'config_option_update' }>
  ): AcpTranslatedDelta[] {
    const configOptions = (update as { configOptions?: unknown[] }).configOptions;
    if (!Array.isArray(configOptions)) {
      this.logger.warn('config_option_update: missing configOptions array', { update });
      return [];
    }

    return [
      {
        type: 'config_options_update',
        configOptions,
      } as AcpTranslatedDelta,
    ];
  }

  private translateUsageUpdate(
    update: Extract<SessionUpdate, { sessionUpdate: 'usage_update' }>
  ): AcpTranslatedDelta[] {
    return [
      {
        type: 'agent_message',
        data: {
          type: 'result',
          result: update,
        },
      },
    ];
  }

  private translateCompactionUpdate(
    update: { compactionId: string; status: string; error?: string | null },
    sessionId: string
  ): AcpTranslatedDelta[] {
    const { compactionId, status } = update;
    if (!(compactionId && ['in_progress', 'completed', 'failed', 'cancelled'].includes(status))) {
      this.logger.warn('compaction_update: unknown ID or status', { compactionId, status });
      return [];
    }
    const key = JSON.stringify([sessionId, compactionId]);
    const previous = this.compactions.get(key);
    // Terminal updates can be repeated to enrich metadata or summaries, not create boundaries.
    if (previous && (previous.status !== 'in_progress' || previous.status === status)) {
      return [];
    }
    this.compactions.set(key, { sessionId, status });
    if (status === 'in_progress') {
      return [{ type: 'compacting_start' }];
    }
    const events: AcpTranslatedDelta[] = [{ type: 'compacting_end' }];
    if (status === 'completed') {
      events.push({ type: 'compact_boundary' });
    } else {
      events.push(...this.translateCompactionFailure(status, update.error));
    }
    return events;
  }

  private translateCompactionFailure(status: string, error?: string | null): AcpTranslatedDelta[] {
    const details = typeof error === 'string' ? error.trim() : undefined;
    const text =
      status === 'cancelled'
        ? 'Context compaction cancelled.'
        : `Context compaction failed.${details ? ` ${details}` : ''}`;
    // Claude carries failures here and suppresses its duplicate local-command stdout.
    return this.translateAgentMessageChunk({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    });
  }

  private translateContextCompactionUpdate(update: ContextCompactionUpdate): AcpTranslatedDelta[] {
    const active = this.extractContextCompactionActiveState(update);
    if (active === null) {
      this.logger.warn('context_compaction: unknown payload shape', { update });
      return [];
    }

    return [{ type: active ? 'compacting_start' : 'compacting_end' }];
  }

  private extractContextCompactionActiveState(update: Record<string, unknown>): boolean | null {
    const nested =
      this.getObject(update.context_compaction) ??
      this.getObject(update.contextCompaction) ??
      this.getObject(update.payload);

    const candidates = [update, ...(nested ? [nested] : [])];
    for (const candidate of candidates) {
      const fromBoolean = this.readCompactionBoolean(candidate);
      if (fromBoolean !== null) {
        return fromBoolean;
      }
    }

    for (const candidate of candidates) {
      const fromString = this.readCompactionStringState(candidate);
      if (fromString !== null) {
        return fromString;
      }
    }

    return null;
  }

  private readCompactionBoolean(source: Record<string, unknown>): boolean | null {
    const booleanFields = ['isCompacting', 'compacting', 'active', 'inProgress', 'in_progress'];
    for (const field of booleanFields) {
      const value = source[field];
      if (typeof value === 'boolean') {
        return value;
      }
    }
    return null;
  }

  private readCompactionStringState(source: Record<string, unknown>): boolean | null {
    const stringFields = ['state', 'status', 'phase', 'event', 'action'];
    for (const field of stringFields) {
      const raw = source[field];
      if (typeof raw !== 'string') {
        continue;
      }
      const normalized = raw.trim().toLowerCase();
      if (
        normalized === 'start' ||
        normalized === 'started' ||
        normalized === 'starting' ||
        normalized === 'begin' ||
        normalized === 'began' ||
        normalized === 'in_progress' ||
        normalized === 'running' ||
        normalized === 'active' ||
        normalized === 'compacting'
      ) {
        return true;
      }
      if (
        normalized === 'end' ||
        normalized === 'ended' ||
        normalized === 'ending' ||
        normalized === 'finish' ||
        normalized === 'finished' ||
        normalized === 'done' ||
        normalized === 'completed' ||
        normalized === 'inactive' ||
        normalized === 'idle' ||
        normalized === 'stopped'
      ) {
        return false;
      }
    }
    return null;
  }

  private getObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    return value as Record<string, unknown>;
  }

  private readSessionUpdateType(update: { sessionUpdate?: unknown }): string {
    if (typeof update.sessionUpdate === 'string') {
      return update.sessionUpdate;
    }
    return 'unknown';
  }
}
