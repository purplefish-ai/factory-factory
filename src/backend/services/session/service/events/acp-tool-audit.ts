import { z } from 'zod';
import {
  type ToolAuditContext,
  type ToolAuditPhase,
  toolAuditObservers,
} from '@/backend/interceptors/tool-audit-observers';
import type { AcpRuntimeEvent } from '@/backend/services/session/service/acp';
import { conversationKind } from './audit-conversation';

/** What the audit needs of a tool call the processor is tracking. */
export interface AuditedToolCall {
  toolUseId: string;
  toolName: string;
  toolInput?: Record<string, unknown>;
  acpKind?: string;
  /** Last ACP status reported, kept so an audit can say a call failed. */
  acpStatus?: string;
  /** The tool's input was handed to observers; set once per call. */
  auditIntentSent?: boolean;
  /** Set when the call was ended locally without a terminal ACP update. */
  orphanReason?: string;
}

/** Where Codex and Claude report a terminal tool's exit; the shared translator drops it. */
const terminalExitSchema = z.object({
  exit_code: z.number().nullable().optional(),
  signal: z.string().nullable().optional(),
});

/** A failed call's error text is bounded here; consumers bound and redact it further. */
const MAX_ERROR_TEXT_CHARS = 1000;

/**
 * Calls reported as finished are remembered so a repeated terminal update, or a
 * late update that rebuilds the processor's pending record, is not reported
 * again. Tool call IDs are unique, so an old ID is never reused. The memory is
 * bounded, so the guarantee covers the most recent calls: a repeat for a call
 * more than this many calls ago would be reported again. Cleared with its session.
 */
const MAX_FINISHED_CALLS = 20_000;

/** Calls dropped from tracking at a prompt-turn boundary, kept so a late result still names them. */
const MAX_RETAINED_CALLS = 1000;

/** The observer's copy of an input, so nothing it does can reach the processor's own object. */
function copyInput(input: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    return structuredClone(input ?? {});
  } catch {
    return { ...input };
  }
}

export interface AuditSessionLookup {
  workspaceId(sessionId: string): string | undefined;
  workingDir(sessionId: string): string | undefined;
  provider(sessionId: string): 'CLAUDE' | 'CODEX' | undefined;
}

/**
 * Reports tool calls to `toolAuditObservers`. Every method returns before doing
 * any work while no observer is registered.
 */
export class AcpToolAudit {
  /** Exit status seen on a raw terminal update, until its tool_result consumes it. */
  private readonly exits = new Map<string, { exitCode: number | null; signal: string | null }>();
  private readonly finished = new Set<string>();
  private readonly retained = new Map<string, AuditedToolCall>();
  /** Calls whose provider reported an input, even an empty one, so their input is known. */
  private readonly inputReported = new Set<string>();

  constructor(private readonly sessions: AuditSessionLookup) {}

  /** Unlike an interceptor context, this exists for every session, with whatever is known. */
  private context(sessionId: string): ToolAuditContext {
    const workspaceId = this.sessions.workspaceId(sessionId);
    const workingDir = this.sessions.workingDir(sessionId);
    const provider = this.sessions.provider(sessionId);
    return {
      sessionId,
      timestamp: new Date(),
      ...(workspaceId ? { workspaceId } : {}),
      ...(workingDir ? { workingDir } : {}),
      ...(provider ? { provider } : {}),
    };
  }

  private exitKey(sessionId: string, toolUseId: string): string {
    return JSON.stringify([sessionId, toolUseId]);
  }

  private bounded(text: string): string {
    if (text.length <= MAX_ERROR_TEXT_CHARS) {
      return text;
    }
    const cut = text.slice(0, MAX_ERROR_TEXT_CHARS);
    // Do not end on half of a surrogate pair.
    const last = cut.charCodeAt(cut.length - 1);
    return last >= 0xd8_00 && last <= 0xdb_ff ? cut.slice(0, -1) : cut;
  }

  /** Returns false if this call was already reported as finished; otherwise remembers it. */
  private markFinished(key: string): boolean {
    if (this.finished.has(key)) {
      return false;
    }
    this.finished.add(key);
    if (this.finished.size > MAX_FINISHED_CALLS) {
      const oldest = this.finished.values().next().value;
      if (oldest !== undefined) {
        this.finished.delete(oldest);
      }
    }
    return true;
  }

  /** Reads what the shared translator drops from a raw update: a terminal exit, and whether an input was reported. */
  observeUpdate(
    sessionId: string,
    update: Extract<AcpRuntimeEvent, { type: 'acp_session_update' }>['update'],
    isHistoryReplay: boolean | undefined
  ): void {
    if (isHistoryReplay || !toolAuditObservers.has()) {
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
      return;
    }
    if (!update.toolCallId) {
      return;
    }
    const rawInput = (update as { rawInput?: unknown }).rawInput;
    if (typeof rawInput === 'object' && rawInput !== null && !Array.isArray(rawInput)) {
      this.inputReported.add(this.exitKey(sessionId, update.toolCallId));
    }
    const meta = (update as { _meta?: { terminal_exit?: unknown } })._meta;
    const exit = terminalExitSchema.safeParse(meta?.terminal_exit);
    if (!exit.success) {
      return;
    }
    this.exits.set(this.exitKey(sessionId, update.toolCallId), {
      exitCode: exit.data.exit_code ?? null,
      signal: exit.data.signal ?? null,
    });
  }

  /**
   * Hands the input to observers once, the first time it is known. Claude
   * announces a call before its command arrives, so waiting for completion would
   * miss a command that never finishes. Marks the call, which the caller keeps.
   */
  intent(sessionId: string, call: AuditedToolCall): void {
    const key = this.exitKey(sessionId, call.toolUseId);
    if (
      call.auditIntentSent ||
      !toolAuditObservers.has() ||
      this.finished.has(key) ||
      this.retained.has(key)
    ) {
      return;
    }
    const input = call.toolInput ?? {};
    // A call with no arguments reports `{}`; that is a known input, not a missing one.
    const known =
      Object.keys(input).length > 0 ||
      this.inputReported.has(this.exitKey(sessionId, call.toolUseId));
    if (!known) {
      return;
    }
    call.auditIntentSent = true;
    const conversation = conversationKind(call.toolName, input);
    if (conversation === 'question') {
      return;
    }
    toolAuditObservers.emit({
      phase: 'intent',
      toolUseId: call.toolUseId,
      toolName: call.toolName,
      ...(call.acpKind ? { kind: call.acpKind } : {}),
      input: conversation === 'plan' ? {} : copyInput(input),
      context: this.context(sessionId),
    });
  }

  /**
   * Keeps a call the processor is dropping at a prompt-turn boundary, so a result
   * that arrives later is still reported with its name and input.
   */
  retain(sessionId: string, call: AuditedToolCall): void {
    // A call whose intent was never reported is not kept: if its input arrives
    // later, that input produces the intent, and the result then pairs with it.
    if (!(toolAuditObservers.has() && call.auditIntentSent)) {
      return;
    }
    const key = this.exitKey(sessionId, call.toolUseId);
    this.retained.delete(key);
    this.retained.set(key, { ...call });
    if (this.retained.size > MAX_RETAINED_CALLS) {
      const oldest = this.retained.keys().next().value;
      if (oldest !== undefined) {
        this.retained.delete(oldest);
      }
    }
  }

  /** `errorText` is read only for a failed call, so a successful call's output is never touched. */
  completed(
    sessionId: string,
    toolUseId: string,
    isError: boolean,
    errorText: () => string,
    pending: AuditedToolCall | undefined
  ): void {
    const exitKey = this.exitKey(sessionId, toolUseId);
    // A late update can rebuild a placeholder record for a call dropped at a turn
    // boundary; what was retained for it names the call, the placeholder does not.
    const kept = this.retained.get(exitKey);
    const call = kept
      ? {
          ...kept,
          acpStatus: pending?.acpStatus ?? kept.acpStatus,
          orphanReason: pending?.orphanReason,
        }
      : pending;
    this.retained.delete(exitKey);
    const exit = this.exits.get(exitKey);
    this.exits.delete(exitKey);
    this.inputReported.delete(exitKey);
    if (!(toolAuditObservers.has() && this.markFinished(exitKey))) {
      return;
    }
    const conversation = conversationKind(call?.toolName, call?.toolInput);
    if (conversation === 'question') {
      return;
    }
    const phase: ToolAuditPhase = call?.orphanReason ? 'orphaned' : 'completed';
    toolAuditObservers.emit({
      phase,
      toolUseId,
      toolName: call?.toolName ?? 'ACP Tool',
      ...(call?.acpKind ? { kind: call.acpKind } : {}),
      input: conversation === 'plan' ? {} : copyInput(call?.toolInput),
      result: {
        isError,
        ...(call?.acpStatus ? { status: call.acpStatus } : {}),
        ...(exit ?? {}),
        // A rejected plan's feedback is the person's own words.
        ...(isError && conversation !== 'plan' ? { errorText: this.bounded(errorText()) } : {}),
      },
      context: this.context(sessionId),
    });
  }

  /** A sub-agent's tool is reported once, when it finishes, so it has no intent record. */
  subagentCompleted(
    sessionId: string,
    subagentId: string,
    tool: {
      toolUseId: string;
      toolName: string;
      input: Record<string, unknown>;
      output?: { content: string; isError: boolean };
    }
  ): void {
    this.subagentEnded('completed', sessionId, subagentId, tool);
  }

  /**
   * A sub-agent's tool that was still running when its tracking was dropped (the
   * session stopped, or the bounded memory evicted it). Its outcome is unknown.
   */
  subagentOrphaned(
    sessionId: string,
    subagentId: string,
    tool: { toolUseId: string; toolName: string; input: Record<string, unknown> }
  ): void {
    this.subagentEnded('orphaned', sessionId, subagentId, tool);
  }

  private subagentEnded(
    phase: 'completed' | 'orphaned',
    sessionId: string,
    subagentId: string,
    tool: {
      toolUseId: string;
      toolName: string;
      input: Record<string, unknown>;
      output?: { content: string; isError: boolean };
    }
  ): void {
    const finishedKey = JSON.stringify([sessionId, subagentId, tool.toolUseId]);
    if (!(toolAuditObservers.has() && this.markFinished(finishedKey))) {
      return;
    }
    const conversation = conversationKind(tool.toolName, tool.input);
    if (conversation === 'question') {
      return;
    }
    const isError = tool.output?.isError === true;
    toolAuditObservers.emit({
      phase,
      toolUseId: tool.toolUseId,
      toolName: tool.toolName,
      input: conversation === 'plan' ? {} : copyInput(tool.input),
      result: {
        isError,
        ...(isError && conversation !== 'plan'
          ? { errorText: this.bounded(tool.output?.content ?? '') }
          : {}),
      },
      context: { ...this.context(sessionId), subagentId },
    });
  }

  clearSession(sessionId: string): void {
    const prefix = `[${JSON.stringify(sessionId)},`;
    for (const keys of [
      this.exits.keys(),
      this.finished.keys(),
      this.inputReported.keys(),
      this.retained.keys(),
    ]) {
      for (const key of [...keys]) {
        if (key.startsWith(prefix)) {
          this.exits.delete(key);
          this.finished.delete(key);
          this.inputReported.delete(key);
          this.retained.delete(key);
        }
      }
    }
  }
}
