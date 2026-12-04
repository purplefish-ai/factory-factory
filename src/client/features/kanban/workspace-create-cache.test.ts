import { describe, expect, it } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import {
  applyOptimisticCreate,
  createOptimisticWorkspaceId,
  dropDeliveredOptimistic,
  dropOptimistic,
  optimisticWorkspaceRow,
  type ProjectWorkspaceList,
  reconcileCreated,
} from './workspace-create-cache';

const projectId = 'project-1';

function row(id: string, name = id) {
  return createOptimisticWorkspaceSummary({ id, projectId, name, ratchetEnabled: false });
}

function list(ids: string[], reviewCount = 3): ProjectWorkspaceList {
  return { workspaces: ids.map((id) => row(id)), reviewCount };
}

const ids = (value: ProjectWorkspaceList | undefined) =>
  value?.workspaces.map((workspace) => workspace.id);

describe('optimisticWorkspaceRow', () => {
  it('shows a manual launch under its name with its ratchet choice', () => {
    const optimistic = optimisticWorkspaceRow('optimistic-1', {
      type: 'MANUAL',
      projectId,
      name: 'Fix the bug',
      ratchetEnabled: false,
    });
    expect(optimistic).toMatchObject({
      id: 'optimistic-1',
      projectId,
      name: 'Fix the bug',
      status: 'NEW',
      worktreePath: null,
      ratchetEnabled: false,
      prMonitoring: { enabled: false },
    });
  });

  it('enables ratcheting by default and names an issue launch generically', () => {
    expect(optimisticWorkspaceRow('a', { type: 'MANUAL', projectId, name: 'Task' })).toMatchObject({
      ratchetEnabled: true,
      prMonitoring: {
        deliveryMode: 'MAIN',
        enabled: true,
        recipientSessionId: null,
        bindingRevision: 0,
        pauseReason: null,
        pendingEventCount: 0,
      },
    });
    expect(
      optimisticWorkspaceRow('b', {
        type: 'GITHUB_ISSUE',
        projectId,
        issueNumber: 7,
        issueUrl: 'https://github.com/o/r/issues/7',
        name: 'Issue title',
        ratchetEnabled: false,
      })
    ).toMatchObject({ name: 'New workspace', ratchetEnabled: true });
  });
});

describe('applyOptimisticCreate', () => {
  it('puts the launch first and keeps every other row and the review count', () => {
    const next = applyOptimisticCreate(list(['existing']), row('optimistic-1'));
    expect(ids(next)).toEqual(['optimistic-1', 'existing']);
    expect(next.reviewCount).toBe(3);
  });

  it('starts a list that has not loaded yet', () => {
    const optimistic = row('optimistic-1');
    expect(applyOptimisticCreate(undefined, optimistic)).toEqual({
      workspaces: [optimistic],
      reviewCount: 0,
    });
  });

  it('never shows the same launch twice', () => {
    const once = applyOptimisticCreate(list(['existing']), row('optimistic-1'));
    expect(ids(applyOptimisticCreate(once, row('optimistic-1')))).toEqual([
      'optimistic-1',
      'existing',
    ]);
  });
});

describe('reconcileCreated', () => {
  const created = { ...row('real-id', 'Created'), createdAt: new Date('2026-12-01') };

  it('replaces the optimistic row with the created workspace and keeps concurrent rows', () => {
    const next = reconcileCreated(list(['optimistic-1', 'concurrent'], 7), created, 'optimistic-1');
    expect(ids(next)).toEqual(['real-id', 'concurrent']);
    expect(next.workspaces[0]).toMatchObject({
      name: 'Created',
      createdAt: new Date('2026-12-01'),
      status: 'NEW',
    });
    expect(next.reviewCount).toBe(7);
  });

  it.each(['FAILED', 'READY'] as const)(
    'keeps a newer %s row a snapshot delivered before the response',
    (status) => {
      const canonical = {
        ...row('real-id', 'Canonical task'),
        status,
        kanbanColumn: 'WAITING' as const,
        isWorking: false,
        initErrorMessage: status === 'FAILED' ? 'Worktree creation failed' : null,
      };
      const concurrent = row('concurrent');
      const current: ProjectWorkspaceList = {
        workspaces: [canonical, row('optimistic-1'), concurrent],
        reviewCount: 7,
      };
      const next = reconcileCreated(current, created, 'optimistic-1');
      expect(next.workspaces).toEqual([canonical, concurrent]);
      expect(next.reviewCount).toBe(7);
    }
  );

  it('adds the created workspace when the list had no optimistic row', () => {
    expect(ids(reconcileCreated(undefined, created, 'optimistic-1'))).toEqual(['real-id']);
  });
});

describe('dropOptimistic', () => {
  it('drops only the optimistic row, keeping rows that arrived during the request', () => {
    const next = dropOptimistic(list(['optimistic-1', 'existing', 'live']), 'optimistic-1');
    expect(ids(next)).toEqual(['existing', 'live']);
    expect(next?.reviewCount).toBe(3);
  });

  it('leaves a list without the row, or no list, untouched', () => {
    const current = list(['existing']);
    expect(dropOptimistic(current, 'optimistic-1')).toBe(current);
    expect(dropOptimistic(undefined, 'optimistic-1')).toBeUndefined();
  });
});

describe('dropDeliveredOptimistic', () => {
  const optimistic = row('optimistic-1', 'Fix the bug');
  const listedIds = new Set(['optimistic-1', 'existing']);
  const withRows = (...rows: ReturnType<typeof row>[]): ProjectWorkspaceList => ({
    workspaces: rows,
    reviewCount: 3,
  });

  it('drops the optimistic row once a new row with its name is listed', () => {
    const next = dropDeliveredOptimistic(
      withRows(optimistic, row('existing'), row('real-id', 'Fix the bug')),
      optimistic,
      listedIds
    );
    expect(ids(next)).toEqual(['existing', 'real-id']);
    expect(next?.reviewCount).toBe(3);
  });

  it('writes nothing until the created workspace is listed', () => {
    // A same-named row listed before the request, a new row with another name
    // and another launch's placeholder with the same name.
    const current = withRows(
      optimistic,
      row('existing', 'Fix the bug'),
      row('live'),
      row(createOptimisticWorkspaceId(), 'Fix the bug')
    );
    expect(dropDeliveredOptimistic(current, optimistic, listedIds)).toBeUndefined();
  });

  it('writes nothing once the optimistic row is gone, or without a list', () => {
    const current = withRows(row('existing'), row('real-id', 'Fix the bug'));
    expect(dropDeliveredOptimistic(current, optimistic, listedIds)).toBeUndefined();
    expect(dropDeliveredOptimistic(undefined, optimistic, listedIds)).toBeUndefined();
  });
});
