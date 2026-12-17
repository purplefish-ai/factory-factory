// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import type { AttentionRow } from '@/client/lib/workspace-attention';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { SessionSummary } from '@/shared/session-runtime';
import { useAttentionVisit, useUnreadAttention } from './use-attention-visit';

const timestamp = '2026-12-01T00:00:00Z';
const row: AttentionRow = {
  ...createOptimisticWorkspaceSummary({
    id: 'ws',
    projectId: 'project',
    name: 'work',
    ratchetEnabled: false,
  }),
  kanbanColumn: 'WAITING',
  pendingRequestType: 'user_question',
};
function request(id: string): SessionSummary {
  return {
    sessionId: 'chat',
    name: null,
    workflow: null,
    model: null,
    persistedStatus: 'RUNNING',
    runtimePhase: 'running',
    processState: 'alive',
    activity: 'WORKING',
    updatedAt: timestamp,
    lastExit: null,
    pendingRequestType: 'user_question',
    pendingTarget: { requestId: id, delivery: 'async', timestamp, preview: 'A private example?' },
  };
}
function Probe({
  workspace,
  chat,
  visit,
}: {
  workspace: AttentionRow;
  chat: string;
  visit: string;
}) {
  useAttentionVisit(workspace, chat, visit, true);
  return <span>{useUnreadAttention(workspace) ? 'unread' : 'seen'}</span>;
}
function renderVisit() {
  const container = document.createElement('div');
  const root = createRoot(container);
  return {
    render(workspace: AttentionRow, chat = 'chat', visit = 'one') {
      flushSync(() => root.render(<Probe workspace={workspace} chat={chat} visit={visit} />));
      return container.textContent;
    },
    unmount: () => root.unmount(),
  };
}
afterEach(() => localStorage.clear());

it('only reads an opened request, including replacements in the same chat', () => {
  const { render, unmount } = renderVisit();
  const first = { ...row, sessionSummaries: [request('one')] };
  const second = { ...row, sessionSummaries: [request('two')] };
  expect(render(first, 'other')).toBe('unread');
  expect(render(first)).toBe('seen');
  expect(
    render({ ...first, sessionSummaries: [{ ...request('one'), updatedAt: '2026-12-07' }] })
  ).toBe('seen');
  expect(render(second)).toBe('unread');
  expect(render(second, 'chat', 'revisit')).toBe('seen');
  expect(JSON.stringify(localStorage)).not.toContain('private example');
  unmount();
  const next = renderVisit();
  expect(next.render(second, 'other')).toBe('seen');
  next.unmount();
});

it.each(['decision', 'reply'] as const)(
  'keys a %s by turn even if its transcript message is rehydrated',
  (kind) => {
    const { render, unmount } = renderVisit();
    const decision = (turnId: string, sourceMessageId: string): AttentionRow => ({
      ...row,
      pendingRequestType: null,
      statusReason: {
        code: kind === 'reply' ? 'ANSWER_AVAILABLE' : 'TURN_ACTION',
        needsUser: true,
        label: 'Choose a color',
        tone: 'attention',
      },
      sessionSummaries: [
        {
          ...request('one'),
          pendingRequestType: null,
          pendingTarget: null,
          inferredAction: {
            kind,
            text: 'Choose a color',
            timestamp,
            turnId,
            sourceMessageId,
          },
        },
      ],
    });
    expect(render(decision('one', 'live'))).toBe('seen');
    expect(render(decision('one', 'restored'))).toBe('seen');
    expect(render(decision('two', 'restored'))).toBe('unread');
    unmount();
  }
);

it.each(['PR_UPDATES_PAUSED', 'READY_TO_MERGE', 'READY_FOR_REVIEW'] as const)(
  'does not mark a workspace status as an unread request for %s',
  (code) => {
    const { render, unmount } = renderVisit();
    const item: AttentionRow = {
      ...row,
      pendingRequestType: null,
      waitingSince: timestamp,
      statusReason: { code, label: 'Review PR', tone: 'attention', needsUser: true },
    };
    expect(render(item)).toBe('seen');
    expect(localStorage.length).toBe(0);
    expect(render({ ...item, waitingSince: '2026-12-02T00:00:00Z' })).toBe('seen');
    unmount();
  }
);

it('keeps a chat error seen until its next occurrence', () => {
  const { render, unmount } = renderVisit();
  const item: AttentionRow = {
    ...row,
    pendingRequestType: null,
    waitingSince: timestamp,
    statusReason: { code: 'SESSION_ERROR', label: 'Retry', tone: 'danger', needsUser: true },
    sessionSummaries: [
      {
        ...request('one'),
        pendingRequestType: null,
        pendingTarget: null,
        runtimePhase: 'error',
        errorMessage: 'Provider unavailable',
      },
    ],
  };
  expect(render(item, 'other')).toBe('unread');
  expect(render(item)).toBe('seen');
  expect(render({ ...item, waitingSince: '2026-12-02T00:00:00Z' })).toBe('unread');
  unmount();
});

it('does not consume a new request in a background tab before it becomes visible', () => {
  const { render, unmount } = renderVisit();
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  try {
    const workspace = { ...row, sessionSummaries: [request('one')] };
    expect(render(workspace)).toBe('unread');
    Reflect.deleteProperty(document, 'hidden');
    flushSync(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(render(workspace)).toBe('seen');
  } finally {
    Reflect.deleteProperty(document, 'hidden');
    unmount();
  }
});
