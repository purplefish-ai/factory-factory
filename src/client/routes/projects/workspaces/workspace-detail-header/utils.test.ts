import { describe, expect, it } from 'vitest';
import { groupWorkspaceSwitcherItems } from './utils';

type TestWorkspace = {
  id: string;
  createdAt: string;
  kanbanColumn: 'WAITING' | 'WORKING' | 'DONE';
  pendingRequestType: string | null;
};

describe('groupWorkspaceSwitcherItems', () => {
  it('matches the sidebar with oldest decisions ahead of newer questions', () => {
    const workspaces: TestWorkspace[] = [
      {
        id: 'waiting-old',
        createdAt: '2025-01-01T00:00:00.000Z',
        kanbanColumn: 'WAITING',
        pendingRequestType: null,
      },
      {
        id: 'waiting-new',
        createdAt: '2025-02-01T00:00:00.000Z',
        kanbanColumn: 'WAITING',
        pendingRequestType: null,
      },
      {
        id: 'waiting',
        createdAt: '2025-03-01T00:00:00.000Z',
        kanbanColumn: 'WAITING',
        pendingRequestType: 'user_question',
      },
      {
        id: 'working',
        createdAt: '2025-04-01T00:00:00.000Z',
        kanbanColumn: 'WORKING',
        pendingRequestType: null,
      },
      {
        id: 'done',
        createdAt: '2025-05-01T00:00:00.000Z',
        kanbanColumn: 'DONE',
        pendingRequestType: null,
      },
    ];

    const grouped = groupWorkspaceSwitcherItems(workspaces as never[]);

    expect(Object.keys(grouped)).toEqual(['waiting', 'working', 'done']);
    expect(grouped.waiting.map((workspace) => workspace.id)).toEqual([
      'waiting-old',
      'waiting-new',
      'waiting',
    ]);
    expect(grouped.working.map((workspace) => workspace.id)).toEqual(['working']);
    expect(grouped.done.map((workspace) => workspace.id)).toEqual(['done']);
  });
});
