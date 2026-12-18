import type { ChatMessage } from '@/shared/acp-protocol';
import { joinCommandArray } from './command-signature';

const SHELL_TOOL_NAMES =
  /^(bash|shell|execute|exec|exec_command|execute_command|local_shell|terminal|run_shell_command)$/i;

interface ToolUse {
  name?: unknown;
  input?: unknown;
}

function commandText(input: unknown): string | null {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const record = input as Record<string, unknown>;
  const value = record.command ?? record.cmd;
  if (typeof value === 'string') {
    return value;
  }
  return Array.isArray(value) ? joinCommandArray(value) : null;
}

function toolUses(message: ChatMessage['message']): ToolUse[] {
  if (!message) {
    return [];
  }
  const found: ToolUse[] = [];
  const event = (message as { event?: { content_block?: ToolUse & { type?: string } } }).event;
  if (event?.content_block?.type === 'tool_use') {
    found.push(event.content_block);
  }
  const content = (message as { message?: { content?: unknown } }).message?.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (item && typeof item === 'object' && (item as { type?: unknown }).type === 'tool_use') {
        found.push(item as ToolUse);
      }
    }
  }
  return found;
}

/** Shell command inputs the agent ran at or after `since`. Reads tool calls only, never output. */
export function shellInputsSince(transcript: readonly ChatMessage[], since: Date): string[] {
  const floor = since.getTime();
  // The transcript may be unsorted; only the matching entries are ordered, by their own counter.
  const found: Array<{ order: number; text: string }> = [];
  for (const entry of transcript) {
    if (entry.source !== 'agent' || Date.parse(entry.timestamp) < floor) {
      continue;
    }
    for (const use of toolUses(entry.message)) {
      if (typeof use.name === 'string' && SHELL_TOOL_NAMES.test(use.name)) {
        const text = commandText(use.input);
        if (text) {
          found.push({ order: entry.order, text });
        }
      }
    }
  }
  return found.sort((a, b) => a.order - b.order).map((item) => item.text);
}
