/**
 * Classifies user-role messages in provider history by who produced them.
 * Markers mirror the ones Factory Factory writes:
 * - mail wake: `WORKSPACE_MAIL_WAKE_PREFIX` in src/shared/workspace-notifications.ts
 * - PR event: `prEventMarker` in src/shared/pr-monitoring.ts
 * - child context: `buildChildWorkspaceContext` in session.prompt-builder.ts
 */

export type PromptOrigin =
  | 'HUMAN'
  | 'MAIL_WAKE'
  | 'CHILD_CONTEXT'
  | 'PR_EVENT'
  | 'COMPACTION'
  | 'INJECTED';

export interface OriginSegment {
  origin: PromptOrigin;
  /** The segment text. Empty for kinds whose text is never needed. */
  text: string;
  /** Why a segment was INJECTED, e.g. `system-reminder`. */
  detail?: string;
}

export interface UserEntryFlags {
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  turnCompanion?: boolean;
  /** The entry's `origin.kind`, when Claude records one (for example `task-notification`). */
  originKind?: string;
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

function injected(detail: string): OriginSegment {
  return { origin: 'INJECTED', text: '', detail };
}

/** Pulls PR-event sections out of a message, keeping human text before and after them. */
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
    const sectionStart = match.index + match[0].length - marker.length;
    const afterMarker = rest.slice(sectionStart);
    // PR sections are single escaped lines; a blank line ends the section.
    const boundary = afterMarker.indexOf('\n\n');
    const suffix = boundary < 0 ? '' : afterMarker.slice(boundary).replace(/^\n+/u, '');
    rest = prefix && suffix ? `${prefix}\n\n${suffix}` : `${prefix}${suffix}`;
    prEvents += 1;
  }
}

function classifyRemainder(text: string): OriginSegment[] {
  const trimmed = text.trim();
  if (!trimmed) {
    return [];
  }
  if (INTERRUPT_PATTERN.test(trimmed)) {
    return [injected('interrupt-notice')];
  }
  if (CODEX_INSTRUCTIONS_PATTERN.test(trimmed)) {
    return [injected('codex-instructions')];
  }
  const tag = INJECTED_LEADING_TAG_PATTERN.exec(trimmed);
  if (tag) {
    return [injected(tag[1] ?? 'tag')];
  }
  return [{ origin: 'HUMAN', text: trimmed }];
}

/**
 * Splits one user-role message into origin segments. A single message can carry
 * several origins because queued messages are batched into one provider turn.
 */
export function classifyUserMessage(rawText: string, flags: UserEntryFlags = {}): OriginSegment[] {
  if (flags.isCompactSummary || rawText.trimStart().startsWith(COMPACTION_PREFIX)) {
    return [{ origin: 'COMPACTION', text: '' }];
  }
  if (flags.isMeta || flags.isVisibleInTranscriptOnly || flags.turnCompanion) {
    return [injected('meta')];
  }
  // Claude tags SDK-submitted prompts `human`, including Factory Factory's own wakes, so only other kinds are decisive.
  if (flags.originKind && flags.originKind !== 'human') {
    return [injected(`origin:${flags.originKind}`)];
  }

  const segments: OriginSegment[] = [];
  let text = rawText;

  const reminders = text.match(SYSTEM_REMINDER_PATTERN)?.length ?? 0;
  if (reminders > 0) {
    text = text.replace(SYSTEM_REMINDER_PATTERN, '');
    segments.push(injected('system-reminder'));
  }

  const trimmedStart = text.trimStart();
  if (trimmedStart.startsWith(CHILD_CONTEXT_PREFIX)) {
    // The context is prepended to the task the parent wrote, so the whole message is not a human prompt.
    segments.push({ origin: 'CHILD_CONTEXT', text: '' });
    return segments;
  }

  const mailWakes = text.match(MAIL_WAKE_PATTERN)?.length ?? 0;
  if (mailWakes > 0) {
    text = text.replace(MAIL_WAKE_PATTERN, '\n\n');
    for (let index = 0; index < mailWakes; index += 1) {
      segments.push({ origin: 'MAIL_WAKE', text: '' });
    }
  }
  const withoutBareMarkers = text.replace(BARE_MAIL_MARKER_PATTERN, '');
  if (withoutBareMarkers !== text) {
    text = withoutBareMarkers;
    segments.push({ origin: 'MAIL_WAKE', text: '' });
  }

  const notifications = text.match(WORKSPACE_NOTIFICATION_PATTERN)?.length ?? 0;
  if (notifications > 0) {
    text = text.replace(WORKSPACE_NOTIFICATION_PATTERN, '\n\n');
    for (let index = 0; index < notifications; index += 1) {
      segments.push(injected('workspace-notification'));
    }
  }

  const { rest, prEvents } = splitPrEvents(text);
  for (let index = 0; index < prEvents; index += 1) {
    segments.push({ origin: 'PR_EVENT', text: '' });
  }

  segments.push(...classifyRemainder(rest));
  return segments;
}
