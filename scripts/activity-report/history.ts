/** Parses Claude and Codex provider history lines into provider-neutral activity. */
import { commandSignatures } from './commands';
import { classifyUserMessage, type PromptOrigin, type UserEntryFlags } from './origin';

export interface TimeWindow {
  /** Inclusive, epoch ms. */
  start: number;
  /** Exclusive, epoch ms. */
  end: number;
}

export interface PromptEvent {
  at: number;
  origin: PromptOrigin;
  /** Only set for HUMAN prompts. */
  text: string;
  detail?: string;
}

export interface TurnActivity {
  startedAt: number;
  signatures: string[];
}

export interface SessionActivity {
  prompts: PromptEvent[];
  assistantMessages: number;
  assistantTimes: number[];
  turns: TurnActivity[];
  toolCounts: Record<string, number>;
  malformedLines: number;
}

const SHELL_TOOLS = new Set(['Bash', 'shell', 'exec_command', 'local_shell', 'shell_command']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTime(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function inWindow(at: number, window: TimeWindow): boolean {
  return at >= window.start && at < window.end;
}

class ActivityBuilder {
  readonly activity: SessionActivity = {
    prompts: [],
    assistantMessages: 0,
    assistantTimes: [],
    turns: [],
    toolCounts: {},
    malformedLines: 0,
  };
  private turn: TurnActivity | null = null;
  private lastSignature: string | null = null;

  constructor(private readonly window: TimeWindow) {}

  prompt(at: number, texts: { origin: PromptOrigin; text: string; detail?: string }[]) {
    if (texts.length === 0) {
      return;
    }
    this.turn = null;
    this.lastSignature = null;
    if (!inWindow(at, this.window)) {
      return;
    }
    for (const segment of texts) {
      this.activity.prompts.push({ at, ...segment });
    }
  }

  assistant(at: number, countAsMessage: boolean) {
    if (!inWindow(at, this.window)) {
      return;
    }
    if (countAsMessage) {
      this.activity.assistantMessages += 1;
    }
    this.activity.assistantTimes.push(at);
    if (!this.turn) {
      this.turn = { startedAt: at, signatures: [] };
      this.activity.turns.push(this.turn);
    }
  }

  tool(at: number, name: string, shellCommand: string | null) {
    if (!inWindow(at, this.window)) {
      return;
    }
    this.assistant(at, false);
    this.activity.toolCounts[name] = (this.activity.toolCounts[name] ?? 0) + 1;
    if (shellCommand !== null && this.turn) {
      for (const signature of commandSignatures(shellCommand)) {
        if (signature !== this.lastSignature) {
          this.turn.signatures.push(signature);
        }
        this.lastSignature = signature;
      }
    }
  }
}

function claudeUserText(content: unknown): { text: string; toolResultOnly: boolean } {
  if (typeof content === 'string') {
    return { text: content, toolResultOnly: false };
  }
  if (!Array.isArray(content)) {
    return { text: '', toolResultOnly: false };
  }
  const texts: string[] = [];
  let toolResults = 0;
  for (const block of content) {
    if (!isRecord(block)) {
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    } else if (typeof block.type === 'string' && block.type.endsWith('tool_result')) {
      toolResults += 1;
    }
  }
  return { text: texts.join('\n'), toolResultOnly: toolResults > 0 && texts.length === 0 };
}

export function parseClaudeHistory(lines: Iterable<string>, window: TimeWindow): SessionActivity {
  const builder = new ActivityBuilder(window);
  const seenMessages = new Set<string>();
  const seenTools = new Set<string>();
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      builder.activity.malformedLines += 1;
      continue;
    }
    if (!isRecord(entry) || entry.isSidechain === true) {
      continue;
    }
    const at = parseTime(entry.timestamp);
    const message = isRecord(entry.message) ? entry.message : {};
    if (at === null) {
      continue;
    }
    if (entry.type === 'user') {
      const { text, toolResultOnly } = claudeUserText(message.content);
      if (toolResultOnly) {
        continue;
      }
      const flags: UserEntryFlags = {
        isMeta: entry.isMeta === true,
        isCompactSummary: entry.isCompactSummary === true,
        isVisibleInTranscriptOnly: entry.isVisibleInTranscriptOnly === true,
        turnCompanion: entry.turnCompanion === true,
        originKind:
          isRecord(entry.origin) && typeof entry.origin.kind === 'string'
            ? entry.origin.kind
            : undefined,
      };
      builder.prompt(at, classifyUserMessage(text, flags));
    } else if (entry.type === 'assistant') {
      const id = typeof message.id === 'string' ? message.id : null;
      const firstSeen = id === null || !seenMessages.has(id);
      if (id !== null) {
        seenMessages.add(id);
      }
      builder.assistant(at, firstSeen);
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (!(isRecord(block) && block.type === 'tool_use' && typeof block.name === 'string')) {
          continue;
        }
        if (typeof block.id === 'string') {
          if (seenTools.has(block.id)) {
            continue;
          }
          seenTools.add(block.id);
        }
        const input = isRecord(block.input) ? block.input : {};
        builder.tool(
          at,
          block.name,
          block.name === 'Bash' && typeof input.command === 'string' ? input.command : null
        );
      }
    }
  }
  return builder.activity;
}

function codexShellCommand(args: unknown): string | null {
  let parsed = args;
  if (typeof args === 'string') {
    try {
      parsed = JSON.parse(args);
    } catch {
      // `custom_tool_call` inputs can be a wrapper expression holding a `cmd` string literal.
      const literal = /\bcmd\s*[:=]\s*("(?:[^"\\]|\\.)*")/u.exec(args)?.[1];
      try {
        const value: unknown = literal ? JSON.parse(literal) : null;
        return typeof value === 'string' ? value : null;
      } catch {
        return null;
      }
    }
  }
  if (!isRecord(parsed)) {
    return null;
  }
  const command = parsed.command ?? parsed.cmd;
  if (typeof command === 'string') {
    return command;
  }
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) {
    const parts = command as string[];
    // ["bash", "-lc", "<script>"]
    const script = parts.length >= 3 && /^-\w*c$/u.test(parts[1] ?? '') ? parts[2] : undefined;
    return script ?? parts.join(' ');
  }
  return null;
}

function codexAssistantText(payload: Record<string, unknown>): string {
  const content = Array.isArray(payload.content) ? payload.content : [];
  return content
    .flatMap((block) =>
      isRecord(block) && block.type === 'output_text' && typeof block.text === 'string'
        ? [block.text]
        : []
    )
    .join('\n');
}

function codexUserText(payload: Record<string, unknown>): string {
  const content = Array.isArray(payload.content) ? payload.content : [];
  return content
    .flatMap((block) =>
      isRecord(block) && block.type === 'input_text' && typeof block.text === 'string'
        ? [block.text]
        : []
    )
    .join('\n');
}

const DUPLICATE_WINDOW_MS = 5000;

/**
 * Codex rollouts record each message twice: as an `event_msg` and as a `response_item`.
 * A message is skipped when the same text from the other source was seen just before.
 */
function isCodexDuplicate(seen: Map<string, number>, key: string, at: number): boolean {
  const previous = seen.get(key);
  seen.set(key, at);
  return previous !== undefined && Math.abs(at - previous) <= DUPLICATE_WINDOW_MS;
}

export function parseCodexHistory(lines: Iterable<string>, window: TimeWindow): SessionActivity {
  const builder = new ActivityBuilder(window);
  const seen = new Map<string, number>();
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      builder.activity.malformedLines += 1;
      continue;
    }
    const at = isRecord(entry) ? parseTime(entry.timestamp) : null;
    if (!(isRecord(entry) && at !== null && isRecord(entry.payload))) {
      continue;
    }
    const { type } = entry;
    const payload = entry.payload;
    if (type === 'event_msg' && payload.type === 'user_message') {
      const text = typeof payload.message === 'string' ? payload.message : '';
      if (!isCodexDuplicate(seen, `u:${text.trim()}`, at)) {
        builder.prompt(at, classifyUserMessage(text));
      }
    } else if (type === 'event_msg' && payload.type === 'agent_message') {
      const text = typeof payload.message === 'string' ? payload.message : '';
      builder.assistant(at, !isCodexDuplicate(seen, `a:${text.trim()}`, at));
    } else if (type === 'response_item' && payload.type === 'message') {
      if (payload.role === 'user') {
        const text = codexUserText(payload);
        if (!isCodexDuplicate(seen, `u:${text.trim()}`, at)) {
          builder.prompt(at, classifyUserMessage(text));
        }
      } else if (payload.role === 'assistant') {
        const text = codexAssistantText(payload);
        builder.assistant(at, !isCodexDuplicate(seen, `a:${text.trim()}`, at));
      }
    } else if (
      type === 'response_item' &&
      (payload.type === 'function_call' || payload.type === 'custom_tool_call') &&
      typeof payload.name === 'string'
    ) {
      const isShell = SHELL_TOOLS.has(payload.name);
      builder.tool(
        at,
        payload.name,
        isShell ? codexShellCommand(payload.arguments ?? payload.input) : null
      );
    }
  }
  return builder.activity;
}
