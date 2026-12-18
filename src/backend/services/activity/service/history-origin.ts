/**
 * Classifies user-role messages in provider history by who produced them, for rebuilding
 * ledger rows when none were recorded at the source. The markers mirror what Factory Factory
 * writes: mail wakes (`WORKSPACE_MAIL_WAKE_PREFIX`), workspace notifications, PR events
 * (`prEventMarker`) and the child workspace context (`buildChildWorkspaceContext`).
 * Provider history tags almost every user entry `human`, so these markers are the only signal.
 */

export type HistoryOrigin = 'HUMAN' | 'MAIL' | 'PR_EVENT' | 'CHILD_CONTEXT' | 'INJECTED';

export interface HistorySegment {
  origin: HistoryOrigin;
  /** The user's text for HUMAN segments; empty otherwise. */
  text: string;
}

const COMPACTION_PREFIX = 'This session is being continued from a previous conversation';
const CHILD_CONTEXT_PREFIX = '## Child Workspace Context';
const MAIL_WAKE_PATTERN =
  /(?:^|\n\n)You have workspace mail \(revision \d+\)\.[^\n]*\n\n<!-- workspace-mail-wake-[^\n]+ -->/gu;
const BARE_MAIL_MARKER_PATTERN = /<!-- workspace-mail-wake-[^\n]+ -->/gu;
const WORKSPACE_NOTIFICATION_PATTERN =
  /(?:^|\n\n)\[Message from (?:parent|child) workspace "[^\n]*"\]: [\s\S]*?\n\n<!-- factory-factory-workspace-notification:[^\n]+ -->/gu;
const PR_EVENT_PATTERN = /(?:^|\n+)(<!-- factory-factory-pr-event:[^\n]+ -->)/u;
const SYSTEM_REMINDER_PATTERN = /<system-reminder>[\s\S]*?<\/system-reminder>/gu;
const INJECTED_LEADING_TAG_PATTERN =
  /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-input|bash-stdout|bash-stderr|environment_context|user_instructions)\b/u;
const CODEX_INSTRUCTIONS_PATTERN = /^\s*# AGENTS\.md instructions for /u;
const INTERRUPT_PATTERN = /^\s*\[Request interrupted by user/u;

const injected = (): HistorySegment => ({ origin: 'INJECTED', text: '' });

/** Pulls PR-event sections out of a message, keeping the text before and after them. */
function splitPrEvents(text: string): { rest: string; prEvents: number } {
  let rest = text;
  let prEvents = 0;
  for (;;) {
    const match = PR_EVENT_PATTERN.exec(rest);
    const marker = match?.[1];
    if (!(match && marker)) {
      return { rest, prEvents };
    }
    const prefix = rest.slice(0, match.index);
    const afterMarker = rest.slice(match.index + match[0].length - marker.length);
    // A PR section is one escaped line; a blank line ends it.
    const boundary = afterMarker.indexOf('\n\n');
    const suffix = boundary < 0 ? '' : afterMarker.slice(boundary).replace(/^\n+/u, '');
    rest = prefix && suffix ? `${prefix}\n\n${suffix}` : `${prefix}${suffix}`;
    prEvents += 1;
  }
}

function classifyRemainder(text: string): HistorySegment[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }
  if (
    INTERRUPT_PATTERN.test(trimmed) ||
    CODEX_INSTRUCTIONS_PATTERN.test(trimmed) ||
    INJECTED_LEADING_TAG_PATTERN.test(trimmed)
  ) {
    return [injected()];
  }
  return [{ origin: 'HUMAN', text: trimmed }];
}

/**
 * Splits one user-role message into origin segments. One message can carry several, because
 * queued messages are batched into one provider turn.
 */
export function classifyHistoryUserMessage(rawText: string): HistorySegment[] {
  if (rawText.trimStart().startsWith(COMPACTION_PREFIX)) {
    return [injected()];
  }
  const segments: HistorySegment[] = [];
  let text = rawText;
  text = text.replace(SYSTEM_REMINDER_PATTERN, '');
  if (text.trimStart().startsWith(CHILD_CONTEXT_PREFIX)) {
    // The context is prepended to the task the parent wrote: none of it is the user's.
    return [...segments, { origin: 'CHILD_CONTEXT', text: '' }];
  }
  const mailWakes = text.match(MAIL_WAKE_PATTERN)?.length ?? 0;
  text = text.replace(MAIL_WAKE_PATTERN, '\n\n');
  for (let index = 0; index < mailWakes; index += 1) {
    segments.push({ origin: 'MAIL', text: '' });
  }
  const withoutBare = text.replace(BARE_MAIL_MARKER_PATTERN, '');
  if (withoutBare !== text) {
    text = withoutBare;
    segments.push({ origin: 'MAIL', text: '' });
  }
  const notifications = text.match(WORKSPACE_NOTIFICATION_PATTERN)?.length ?? 0;
  text = text.replace(WORKSPACE_NOTIFICATION_PATTERN, '\n\n');
  for (let index = 0; index < notifications; index += 1) {
    segments.push({ origin: 'MAIL', text: '' });
  }
  const { rest, prEvents } = splitPrEvents(text);
  for (let index = 0; index < prEvents; index += 1) {
    segments.push({ origin: 'PR_EVENT', text: '' });
  }
  segments.push(...classifyRemainder(rest));
  return segments;
}
