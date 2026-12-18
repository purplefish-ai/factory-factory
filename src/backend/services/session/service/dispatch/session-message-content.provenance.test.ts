import { describe, expect, it } from 'vitest';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { provenanceForQueuedMessages } from './session-message-content';

const settings = {
  selectedModel: null,
  reasoningEffort: null,
  thinkingEnabled: false,
  planModeEnabled: false,
};
const message = (overrides: Partial<QueuedMessage>): QueuedMessage => ({
  id: 'm1',
  text: 'hello',
  timestamp: '2026-01-01T00:00:00.000Z',
  settings,
  ...overrides,
});

describe('provenanceForQueuedMessages', () => {
  it('tags every queue entry path with its origin', () => {
    const segments = provenanceForQueuedMessages([
      message({ id: 'typed', text: 'fix the bug' }),
      message({ id: 'workspace-mail-wake-w:1', text: '<wake>' }),
      message({ id: 'workspace-notification-n1', text: '[Message from child workspace "x"]' }),
      message({
        id: 'pr-event-queued-k',
        text: 'PR updated',
        source: { type: 'pr_event', request: {} as never },
      }),
      message({ id: 'initial-workspace-w1', text: 'first instruction' }),
      message({ id: 'initial-session-s1', text: 'typed in a second chat' }),
      message({ id: 'initial-create-r1-d-s2', text: 'typed at creation' }),
    ]);
    expect(segments.map((s) => [s.origin, s.sourceRef])).toEqual([
      ['HUMAN', 'typed'],
      ['MAIL', 'workspace-mail-wake-w:1'],
      ['MAIL', 'workspace-notification-n1'],
      ['PR_EVENT', 'pr-event-queued-k@2026-01-01T00:00:00.000Z'],
      ['INITIAL_INSTRUCTION', 'initial-workspace-w1'],
      ['HUMAN', 'initial-session-s1'],
      ['HUMAN', 'initial-create-r1-d-s2'],
    ]);
  });

  it("keeps text only for the user's own words", () => {
    const [mail, pr] = provenanceForQueuedMessages([
      message({ id: 'workspace-mail-wake-a', text: 'secret body' }),
      message({ id: 'p', text: 'details', source: { type: 'pr_event', request: {} as never } }),
    ]);
    expect(mail?.text).toBe('workspace mail');
    expect(pr?.text).toBe('PR update');
  });
});
