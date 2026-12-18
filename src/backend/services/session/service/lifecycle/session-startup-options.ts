import { randomUUID } from 'node:crypto';
import type { EventInitialPermit } from '@/backend/services/session/service/event-agent/event-session-authority';
import type { PromptProvenance } from '@/shared/activity-ledger';
export type SessionStartupModePreset = 'non_interactive' | 'plan';

export type GetOrCreateSessionClientOptions = {
  eventInitial?: EventInitialPermit;
  assertCurrent?: () => Promise<void>;
  assertCurrentSync?: () => void;
  resumePolicy?: 'allow_fallback' | 'require_existing';
  /** Initial attachment adopts the conversation's model and applies workspace access. */
  attachProviderHistory?: (assertCurrent: () => void) => Promise<void>;
  thinkingEnabled?: boolean;
  model?: string;
  reasoningEffort?: string | null;
  planModeEnabled?: boolean;
  startupModePreset?: SessionStartupModePreset;
};

export type StartSessionOptions = {
  assertCurrent?: () => Promise<void>;
  assertCurrentSync?: () => void;
  initialPrompt?: string;
  initialPromptIsDefault?: boolean;
  /** Who wrote an explicit initial prompt. Defaults to the user; the default prompt is SYSTEM. */
  initialPromptOrigin?: 'HUMAN' | 'AUTOMATION' | 'SYSTEM';
  startupModePreset?: SessionStartupModePreset;
};

export function startupPromptProvenance(
  sessionId: string,
  prompt: string,
  options: StartSessionOptions | undefined
): PromptProvenance {
  const origin =
    options?.initialPromptIsDefault || options?.initialPrompt === undefined
      ? 'SYSTEM'
      : (options?.initialPromptOrigin ?? 'HUMAN');
  return [
    {
      origin,
      // A start can legitimately send the same words twice, so each send gets its own reference.
      sourceRef: `startup-${sessionId}-${randomUUID()}`,
      text: origin === 'HUMAN' ? prompt : 'initial prompt',
    },
  ];
}
