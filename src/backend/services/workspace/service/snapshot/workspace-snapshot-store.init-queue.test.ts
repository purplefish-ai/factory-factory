import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { deriveWorkspaceFlowState } from '@/shared/workspace-flow-state';
import { SNAPSHOT_CHANGED, WorkspaceSnapshotStore } from './workspace-snapshot-store.service';

const stores: WorkspaceSnapshotStore[] = [];
function createStore() {
  const store = new WorkspaceSnapshotStore();
  store.configure({
    deriveFlowState: (input) =>
      deriveWorkspaceFlowState({
        ...input,
        prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
      }),
    deriveSidebarStatus: deriveWorkspaceSidebarStatus,
  });
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.clear();
  }
});

describe('provisioning queue position', () => {
  it('shows a waiting NEW workspace as waiting to set up, in the working column', () => {
    const store = createStore();
    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    const changed = vi.fn();
    store.on(SNAPSHOT_CHANGED, changed);

    expect(store.publishInitQueuePosition('ws', 2)).toEqual({
      accepted: true,
      changed: true,
      emitted: true,
    });
    const entry = store.getByWorkspaceId('ws');
    expect(entry?.initQueuePosition).toBe(2);
    expect(entry?.statusReason).toMatchObject({
      code: 'WAITING_FOR_SETUP',
      label: 'Waiting to set up (2 ahead)',
    });
    expect(entry?.kanbanColumn).toBe('WORKING');
    expect(changed).toHaveBeenCalledOnce();
  });

  it('returns to setting up when the workspace leaves the queue', () => {
    const store = createStore();
    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    store.publishInitQueuePosition('ws', 0);
    store.publishInitQueuePosition('ws', null);
    expect(store.getByWorkspaceId('ws')?.statusReason.code).toBe('SETTING_UP');
  });

  it('does not emit when the position is unchanged', () => {
    const store = createStore();
    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    store.publishInitQueuePosition('ws', 1);
    const changed = vi.fn();
    store.on(SNAPSHOT_CHANGED, changed);
    expect(store.publishInitQueuePosition('ws', 1)).toEqual({
      accepted: true,
      changed: false,
      emitted: false,
    });
    expect(changed).not.toHaveBeenCalled();
  });

  it('applies a position published before the entry exists, without creating it', () => {
    const store = createStore();
    expect(store.publishInitQueuePosition('ws', 1).accepted).toBe(false);
    expect(store.getByWorkspaceId('ws')).toBeUndefined();

    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    expect(store.getByWorkspaceId('ws')?.statusReason.code).toBe('WAITING_FOR_SETUP');
  });

  it('never revives a removed entry or touches an archiving one', () => {
    const store = createStore();
    store.upsert('archiving', { projectId: 'project', status: 'ARCHIVING' }, 'seed', 100);
    expect(store.publishInitQueuePosition('archiving', 0).accepted).toBe(false);

    store.upsert('removed', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    store.remove('removed', 200);
    expect(store.publishInitQueuePosition('removed', 0).accepted).toBe(false);
    expect(store.getByWorkspaceId('removed')).toBeUndefined();
  });

  it('keeps a position across removal until the queue clears it', () => {
    const store = createStore();
    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 100);
    store.publishInitQueuePosition('ws', 1);
    store.remove('ws', 200);

    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 300);
    expect(store.getByWorkspaceId('ws')?.initQueuePosition).toBe(1);

    store.publishInitQueuePosition('ws', null);
    store.remove('ws', 400);
    store.upsert('ws', { projectId: 'project', status: 'NEW' }, 'seed', 500);
    expect(store.getByWorkspaceId('ws')?.initQueuePosition).toBeUndefined();
  });
});
