import { expect, it, vi } from 'vitest';
import { deriveWorkspaceFlowState, WorkspaceSnapshotStore } from '@/backend/services/workspace';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { SnapshotReconciliationService } from './snapshot-reconciliation.orchestrator';
import { createMockBridges, createMockWorkspace } from './snapshot-reconciliation.test-helpers';

it('restores stored Done entries on the first pass and clears stale ones', async () => {
  const writes: Array<[string, string | null]> = [];
  const store = new WorkspaceSnapshotStore();
  store.configure({
    deriveFlowState: (input) =>
      deriveWorkspaceFlowState({
        ...input,
        prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
      }),
    deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    persistDoneSince: (workspaceId, doneSince) => writes.push([workspaceId, doneSince]),
  });
  const noPr = { prUrl: null, prNumber: null, prState: 'NONE', prCiStatus: 'UNKNOWN' };
  const workspaces = [
    createMockWorkspace({ id: 'done', ...noPr, doneAt: new Date('2026-12-15T10:00:00Z') }),
    createMockWorkspace({ id: 'unknown', ...noPr, doneAt: null }),
    // An open PR waiting for review is not in Done, so its stored entry is stale.
    createMockWorkspace({ id: 'stale', doneAt: new Date('2026-12-14T10:00:00Z') }),
  ];
  const service = new SnapshotReconciliationService({
    createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
    gitOpsService: { getWorkspaceGitStats: vi.fn(async () => null) },
    session: createMockBridges().session,
    workspaceMaintenanceService: {
      findActiveWithSessionsAndProject: vi.fn(async () => workspaces),
    },
    workspaceSnapshotStore: store,
  } as never);

  await service.reconcile();
  expect(store.getByWorkspaceId('done')).toMatchObject({
    kanbanColumn: 'DONE',
    doneSince: '2026-12-15T10:00:00.000Z',
  });
  expect(store.getByWorkspaceId('unknown')).toMatchObject({ kanbanColumn: 'DONE' });
  expect(store.getByWorkspaceId('unknown')?.doneSince ?? null).toBeNull();
  expect(store.getByWorkspaceId('stale')?.kanbanColumn).not.toBe('DONE');
  expect(writes).toEqual([['stale', null]]);

  // A later pass reads the same stale row but must not repeat the write.
  await service.reconcile();
  expect(writes).toEqual([['stale', null]]);
  store.clear();
});
