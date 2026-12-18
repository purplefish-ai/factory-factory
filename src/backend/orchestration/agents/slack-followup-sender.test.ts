import { expect, it, vi } from 'vitest';
import { slackFollowupSender } from './slack-followup-dispatch.orchestrator';

it('sends a Slack follow-up with a system origin and a label, not the reply text', async () => {
  const sendSessionMessage = vi.fn().mockResolvedValue(undefined);
  const guard = { check: vi.fn(), assertCurrent: vi.fn(), onBeforePromptSend: vi.fn() };
  await slackFollowupSender(() => ({ sendSessionMessage }))('session-1', 'a private reply', guard);
  expect(sendSessionMessage).toHaveBeenCalledExactlyOnceWith(
    'session-1',
    'a private reply',
    [expect.objectContaining({ origin: 'SYSTEM', text: 'Slack follow-up' })],
    guard
  );
});
