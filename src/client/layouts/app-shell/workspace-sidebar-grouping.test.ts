import { describe, expect, it, vi } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { ServerWorkspace } from './sidebar-workspace';
import { groupWorkspacesForSidebar } from './workspace-sidebar-grouping';

function makeWorkspace(
  overrides: Partial<ServerWorkspace> & { id: string; name: string; createdAt: string }
): ServerWorkspace {
  const { id, name, createdAt, ...rest } = overrides;
  return {
    ...createOptimisticWorkspaceSummary({ id, projectId: 'project', name, ratchetEnabled: true }),
    createdAt,
    isWorking: false,
    gitStats: null,
    branchName: null,
    prUrl: null,
    prNumber: null,
    prState: 'NONE',
    prCiStatus: 'UNKNOWN',
    kanbanColumn: 'WAITING',
    ...rest,
  };
}

describe('groupWorkspacesForSidebar', () => {
  it('orders done workspaces by when they moved into Done, newest first', () => {
    const mergedLater = makeWorkspace({
      id: 'merged-later',
      name: 'Merged later',
      kanbanColumn: 'DONE',
      createdAt: '2026-03-01',
      lastActivityAt: '2026-03-02',
      doneSince: '2026-03-06T00:00:00Z',
    });
    const chattedLater = makeWorkspace({
      id: 'chatted-later',
      name: 'Chatted later',
      kanbanColumn: 'DONE',
      createdAt: '2026-03-01',
      lastActivityAt: '2026-03-04',
      doneSince: '2026-03-04T00:00:00Z',
    });
    expect(groupWorkspacesForSidebar([chattedLater, mergedLater]).done).toEqual([
      mergedLater,
      chattedLater,
    ]);
  });

  it('orders done workspaces with an unknown entry by most recent activity', () => {
    const first = makeWorkspace({
      id: '1',
      name: 'First',
      kanbanColumn: 'DONE',
      createdAt: '2026-03-01',
      lastActivityAt: '2026-03-05',
    });
    const second = makeWorkspace({
      id: '2',
      name: 'Second',
      kanbanColumn: 'DONE',
      createdAt: '2026-03-02',
      lastActivityAt: '2026-03-03',
    });
    expect(groupWorkspacesForSidebar([second, first]).done).toEqual([first, second]);
  });

  it('groups strictly by kanbanColumn', () => {
    const workspaces = [
      makeWorkspace({
        id: 'waiting-and-working',
        name: 'Waiting and working',
        createdAt: '2024-02-01T00:00:00Z',
        kanbanColumn: 'WAITING',
        isWorking: true,
      }),
      makeWorkspace({
        id: 'done-and-working',
        name: 'Done and working',
        createdAt: '2024-02-02T00:00:00Z',
        kanbanColumn: 'DONE',
        isWorking: true,
      }),
      makeWorkspace({
        id: 'waiting-only',
        name: 'Waiting only',
        createdAt: '2024-02-03T00:00:00Z',
        kanbanColumn: 'WAITING',
        isWorking: false,
      }),
      makeWorkspace({
        id: 'working-only',
        name: 'Working only',
        createdAt: '2024-02-04T00:00:00Z',
        kanbanColumn: 'WORKING',
        isWorking: false,
      }),
    ];

    const grouped = groupWorkspacesForSidebar(workspaces);

    expect(grouped.waiting.map((workspace) => workspace.id)).toEqual([
      'waiting-and-working',
      'waiting-only',
    ]);
    expect(grouped.working.map((workspace) => workspace.id)).toEqual(['working-only']);
    expect(grouped.done.map((workspace) => workspace.id)).toEqual(['done-and-working']);
  });
});

it('orders all requests by age even when an older request is nonblocking', () => {
  const row = (id: string, delivery: 'async' | 'blocking', timestamp: string) =>
    makeWorkspace({
      id,
      name: id,
      createdAt: '2026-11-01',
      isWorking: true,
      pendingRequestType: 'user_question',
      sessionSummaries: [
        {
          sessionId: id,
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
          pendingTarget: { requestId: id, delivery, timestamp, preview: 'Which target?' },
        },
      ],
    });
  const early = '2026-11-02T00:00:00Z';
  const late = '2026-11-04T00:00:00Z';
  const rows = [
    makeWorkspace({
      id: 'decision',
      name: 'Merge?',
      createdAt: '2026-11-01',
      waitingSince: '2026-11-03T00:00:00Z',
    }),
    row('c', 'async', late),
    row('b', 'async', early),
    row('a', 'async', early),
    row('sync', 'blocking', late),
  ];
  const groups = groupWorkspacesForSidebar(rows);
  expect(groups.waiting.map((w) => w.id)).toEqual(['a', 'b', 'decision', 'c', 'sync']);
  expect(groups.working).toEqual([]);
  vi.useFakeTimers({ now: new Date(late) });
  try {
    vi.advanceTimersByTime(31_000);
    const progressed = rows.map((workspace) =>
      workspace.id === 'a'
        ? {
            ...workspace,
            lastActivityAt: new Date().toISOString(),
            sessionSummaries: workspace.sessionSummaries?.map((session) => ({
              ...session,
              updatedAt: new Date().toISOString(),
            })),
          }
        : workspace
    );
    const updated = groupWorkspacesForSidebar(progressed);
    expect(updated.waiting.map((workspace) => workspace.id)).toEqual(
      groups.waiting.map((workspace) => workspace.id)
    );
    expect(updated.working).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
