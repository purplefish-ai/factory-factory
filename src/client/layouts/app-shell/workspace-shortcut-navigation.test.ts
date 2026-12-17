import { expect, it, vi } from 'vitest';
import { attentionDismissal, workspaceAction } from '@/client/lib/workspace-attention';
import { getWorkspacePath, getWorkspaceTarget } from '@/client/lib/workspace-navigation';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { SessionSummary } from '@/shared/session-runtime';
import type { ServerWorkspace } from './sidebar-workspace';
import {
  getAdjacentWorkspaceId,
  getAdjacentAttentionTarget,
  getSidebarWorkspaceOrder,
} from './workspace-shortcut-navigation';
it('steps and wraps workspaces without redirecting a single-item list to itself', () => {
  expect(getAdjacentWorkspaceId(['a', 'b'], 'b', 1)).toBe('a');
  expect(getAdjacentWorkspaceId(['a', 'b'], undefined, -1)).toBe('b');
  expect(getAdjacentWorkspaceId(['a'], 'a', 1)).toBeNull();
  expect(getAdjacentWorkspaceId([], undefined, 1)).toBeNull();
});

function session(sessionId: string, delivery: 'async' | 'blocking'): SessionSummary {
  return {
    sessionId,
    name: null,
    workflow: null,
    model: null,
    persistedStatus: 'RUNNING',
    runtimePhase: 'running',
    processState: 'alive',
    activity: 'WORKING',
    updatedAt: '2026-01-01T00:00:00Z',
    lastExit: null,
    pendingRequestType: 'user_question',
    pendingTarget: {
      delivery,
      timestamp: '2026-01-01T00:00:00Z',
      requestId: `request-${sessionId}`,
      preview: 'Which action?',
    },
  };
}

const waiting: ServerWorkspace = {
  ...createOptimisticWorkspaceSummary({
    id: 'a',
    projectId: 'project',
    name: 'A',
    ratchetEnabled: true,
  }),
  kanbanColumn: 'WAITING',
  pendingRequestType: 'user_question',
  sessionSummaries: [session('b', 'async'), session('c', 'blocking')],
};

it('keeps retained requests out of the preview during setup', () => {
  const setup = { ...waiting, kanbanColumn: 'WORKING' as const };
  expect(workspaceAction(setup)).toEqual({ pendingRequestType: null, question: null, text: null });
  expect(getWorkspaceTarget(setup)).toEqual({ workspaceId: setup.id });
  expect(workspaceAction(waiting).text).toBe('Which action?');
});

it('steps through durable attention targets including another chat in the same workspace', () => {
  const working = { ...waiting, id: 'working', kanbanColumn: 'WORKING' as const };
  const done = { ...waiting, id: 'done', kanbanColumn: 'DONE' as const };
  const recovery = {
    ...waiting,
    id: 'recovery',
    waitingSince: '2026-01-03T00:00:00Z',
    pendingRequestType: null,
    sessionSummaries: [],
  };
  const items = getSidebarWorkspaceOrder([working, done, recovery, waiting]);
  expect(items.map((item) => item.id)).toEqual(['a', 'recovery', 'working', 'done']);
  expect(getAdjacentAttentionTarget(items, 'working', null)).toEqual({
    workspaceId: 'a',
    sessionId: 'b',
    requestId: 'request-b',
  });
  expect(getAdjacentAttentionTarget(items, 'a', 'b')).toEqual({
    workspaceId: 'a',
    sessionId: 'c',
    requestId: 'request-c',
  });
  expect(getAdjacentAttentionTarget(items, 'a', 'c')).toEqual({ workspaceId: 'recovery' });
  expect(getAdjacentAttentionTarget(items, 'working', null, -1)).toEqual({
    workspaceId: 'recovery',
  });
  expect(getAdjacentAttentionTarget(items, 'a', 'c', -1)).toEqual({
    workspaceId: 'a',
    sessionId: 'b',
    requestId: 'request-b',
  });
  expect(getAdjacentAttentionTarget(items, 'a', 'b', -1)).toEqual({ workspaceId: 'recovery' });
  expect(getAdjacentAttentionTarget([working, done], 'working', null)).toBeNull();
  expect(getAdjacentAttentionTarget([recovery], 'recovery', null)).toBeNull();
});

it('links to the owning chat and request without leaking the preview or losing a late request', () => {
  const workspace = { ...waiting, sessionSummaries: [session('a/b&c', 'async')] };
  expect(getWorkspacePath('slug', workspace)).toBe(
    '/projects/slug/workspaces/a?session=a%2Fb%26c&request=request-a%2Fb%26c'
  );
  expect(
    getWorkspaceTarget({
      ...workspace,
      statusReason: { ...workspace.statusReason, code: 'SETUP_FAILED' },
    })
  ).toEqual({ workspaceId: 'a' });
});

it('keeps a continuing question as the shortcut target through progress and elapsed time', () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  try {
    const question = session('active', 'async');
    const target = { workspaceId: 'a', sessionId: 'active', requestId: 'request-active' };
    const workspace = { ...waiting, sessionSummaries: [question] };
    expect(getAdjacentAttentionTarget([workspace], 'a', 'other')).toEqual(target);
    vi.advanceTimersByTime(31_000);
    const update = {
      ...workspace,
      lastActivityAt: new Date().toISOString(),
      sessionSummaries: [{ ...question, updatedAt: new Date().toISOString() }],
    };
    expect(getAdjacentAttentionTarget([update], 'a', 'other')).toEqual(target);
  } finally {
    vi.useRealTimers();
  }
});

it('links to the source reply without embedding its contents', () => {
  const row: ServerWorkspace = {
    ...waiting,
    pendingRequestType: null,
    isWorking: false,
    statusReason: {
      code: 'TURN_ACTION',
      label: 'Select a region',
      needsUser: true,
      tone: 'attention',
    },
    sessionSummaries: ['second', 'first'].map((id, index) => ({
      ...session(id, 'async'),
      pendingRequestType: null,
      pendingTarget: null,
      runtimePhase: 'idle',
      activity: 'IDLE',
      inferredAction: {
        kind: 'decision',
        text: 'Select a region',
        timestamp: index ? '2026-01-01T12:00:00Z' : '2026-01-02T12:00:00Z',
        sourceMessageId: `m/${id}`,
      },
    })),
  };
  expect(getWorkspacePath('slug', row)).toBe(
    '/projects/slug/workspaces/a?session=first&message=m%2Ffirst'
  );
  expect(getAdjacentAttentionTarget([row], 'a', 'first')).toEqual({
    workspaceId: 'a',
    sessionId: 'second',
    messageId: 'm/second',
  });
  expect(getWorkspacePath('slug', { ...row, kanbanColumn: 'WORKING' })).toBe(
    '/projects/slug/workspaces/a'
  );
});

it('opens and dismisses the answer in Needs attention without consuming a sibling confirmation', () => {
  const answer: SessionSummary = {
    ...session('answer', 'async'),
    pendingRequestType: null,
    pendingTarget: null,
    inferredAction: {
      kind: 'reply',
      text: 'Report ready',
      timestamp: '2026-01-01T00:00:00Z',
      sourceMessageId: 'report',
      turnId: 'turn',
    },
  };
  const confirmation: SessionSummary = {
    ...answer,
    sessionId: 'merge',
    inferredAction: {
      kind: 'reply',
      delegatedMerge: true,
      text: 'Queued',
      timestamp: '2026-01-02T00:00:00Z',
      sourceMessageId: 'queued',
    },
  };
  const row: ServerWorkspace = {
    ...waiting,
    pendingRequestType: null,
    kanbanColumn: 'WAITING',
    statusReason: {
      code: 'ANSWER_AVAILABLE',
      needsUser: true,
      label: 'Report ready',
      tone: 'attention',
    },
    sessionSummaries: [confirmation, answer],
  };
  expect(getWorkspaceTarget(row)).toEqual({
    workspaceId: 'a',
    sessionId: 'answer',
    messageId: 'report',
  });
  expect(getAdjacentAttentionTarget([row], undefined, null)).toEqual(getWorkspaceTarget(row));
  expect(attentionDismissal(row)).toEqual({ sessionId: 'answer', turnId: 'turn', key: null });
  expect(attentionDismissal(row, 'other')).toBeNull();
  const sibling: SessionSummary = {
    ...answer,
    sessionId: 'other',
    inferredAction: {
      ...answer.inferredAction!,
      turnId: 'another',
      sourceMessageId: 'other-report',
    },
  };
  const rows = [{ ...row, sessionSummaries: [confirmation, answer, sibling] }];
  expect(getAdjacentAttentionTarget(rows, 'a', 'answer')).toEqual({
    workspaceId: 'a',
    sessionId: 'other',
    messageId: 'other-report',
  });
  expect(getAdjacentAttentionTarget(rows, 'a', 'other')).toEqual(getWorkspaceTarget(row));
  const stale: ServerWorkspace = {
    ...row,
    kanbanColumn: 'WAITING',
    statusReason: {
      code: 'TURN_ACTION',
      needsUser: true,
      label: 'Choose a region',
      tone: 'attention',
    },
  };
  expect(getAdjacentAttentionTarget([stale], undefined, null)).toBeNull();
  expect(attentionDismissal(stale, 'answer')).toBeNull();
  const decision: SessionSummary = {
    ...answer,
    sessionId: 'decision',
    inferredAction: {
      kind: 'decision',
      text: 'Choose a region',
      timestamp: '2026-01-03T00:00:00Z',
      sourceMessageId: 'choose',
    },
  };
  const mixed = { ...stale, sessionSummaries: [answer, decision] };
  expect(getAdjacentAttentionTarget([mixed], undefined, null)?.sessionId).toBe('decision');
  expect(getAdjacentAttentionTarget([mixed], 'a', 'decision')).toBeNull();
});
