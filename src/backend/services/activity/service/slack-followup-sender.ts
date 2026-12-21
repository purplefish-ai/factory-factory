import { randomUUID } from 'node:crypto';
import type { PromptProvenance } from '@/shared/activity-ledger';

type SenderGuard = {
  check(): Promise<void>;
  assertCurrent(): void;
  onBeforePromptSend(): void;
};

/** Sends a follow-up as a system prompt: the Slack reply is not the user typing in the app. */
export function slackFollowupSender(
  sessions: () => {
    sendSessionMessage(
      sessionId: string,
      message: string,
      provenance: PromptProvenance,
      guard: SenderGuard
    ): Promise<void>;
  }
) {
  return (sessionId: string, message: string, guard: SenderGuard) =>
    sessions().sendSessionMessage(
      sessionId,
      message,
      [
        {
          origin: 'SYSTEM',
          sourceRef: `slack-followup-${randomUUID()}`,
          text: 'Slack follow-up',
        },
      ],
      guard
    );
}
