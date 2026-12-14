import { expect, it, vi } from 'vitest';
import { getWorkspacePath, getWorkspaceTarget } from '@/client/lib/workspace-navigation';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { SessionSummary } from '@/shared/session-runtime';
import type { ServerWorkspace } from './sidebar-workspace';
import {
  getAdjacentWorkspaceId,
  getNextWorkspaceNeedingInput,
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

it('steps through durable attention targets including another chat in the same workspace', () => {
  const working = { ...waiting, id: 'working', kanbanColumn: 'WORKING' as const };
  const done = { ...waiting, id: 'done', kanbanColumn: 'DONE' as const };
  const recovery = { ...waiting, id: 'recovery', pendingRequestType: null, sessionSummaries: [] };
  const items = getSidebarWorkspaceOrder([working, done, recovery, waiting]);
  expect(items.map((item) => item.id)).toEqual(['a', 'recovery', 'working', 'done']);
  expect(getNextWorkspaceNeedingInput(items, 'working', null)).toEqual({
    workspaceId: 'a',
    sessionId: 'c',
    requestId: 'request-c',
  });
  expect(getNextWorkspaceNeedingInput(items, 'a', 'c')).toEqual({
    workspaceId: 'a',
    sessionId: 'b',
    requestId: 'request-b',
  });
  expect(getNextWorkspaceNeedingInput(items, 'a', 'b')).toEqual({ workspaceId: 'recovery' });
  expect(getNextWorkspaceNeedingInput([working, done], 'working', null)).toBeNull();
  expect(getNextWorkspaceNeedingInput([recovery], 'recovery', null)).toBeNull();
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
    expect(getNextWorkspaceNeedingInput([workspace], 'a', 'other')).toEqual(target);
    vi.advanceTimersByTime(31_000);
    const update = {
      ...workspace,
      lastActivityAt: new Date().toISOString(),
      sessionSummaries: [{ ...question, updatedAt: new Date().toISOString() }],
    };
    expect(getNextWorkspaceNeedingInput([update], 'a', 'other')).toEqual(target);
  } finally {
    vi.useRealTimers();
  }
});
