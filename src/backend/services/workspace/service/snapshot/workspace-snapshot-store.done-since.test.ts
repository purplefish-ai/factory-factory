import { afterEach, describe, expect, it } from 'vitest';
import { authoritativeSnapshotInput } from '@/test-utils/workspace-snapshot-contract';
import { WorkspaceSnapshotStore } from './workspace-snapshot-store.service';

const stores: WorkspaceSnapshotStore[] = [];
function createStore() {
  const store = new WorkspaceSnapshotStore();
  const writes: Array<{ workspaceId: string; doneSince: string | null }> = [];
  store.configure({
    persistDoneSince: (workspaceId, doneSince) => writes.push({ workspaceId, doneSince }),
    deriveFlowState: () => ({
      phase: 'NO_PR',
      ciObservation: 'CHECKS_UNKNOWN',
      hasActivePr: false,
      isWorking: false,
      shouldAnimateRatchetButton: false,
    }),
    deriveSidebarStatus: ({ isWorking }) => ({
      activityState: isWorking ? 'WORKING' : 'IDLE',
      ciState: 'NONE',
    }),
  });
  stores.push(store);
  return { store, writes };
}
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.clear();
  }
});

const iso = (ms: number) => new Date(ms).toISOString();
const seed = (isWorking: boolean) => ({
  ...authoritativeSnapshotInput(),
  hasHadSessions: true,
  isWorking,
});

describe('observed Done entry', () => {
  it('records entry into Done, keeps it across Done reasons and clears it on exit', () => {
    const { store } = createStore();
    store.upsert('ws', seed(true), 'seed', 100);
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'WORKING',
      summaryVersion: 1,
    });
    store.upsert('ws', { isWorking: false }, 'runtime', 200);
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'DONE',
      doneSince: iso(200),
    });
    store.upsert('ws', { name: 'Rename' }, 'metadata', 300);
    store.upsert(
      'ws',
      { prUrl: 'https://github.com/org/repo/pull/1', prState: 'MERGED', prCollectionRevision: 1 },
      'pr',
      400
    );
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'DONE',
      statusReason: { code: 'MERGED' },
      doneSince: iso(200),
    });
    store.upsert('ws', { isWorking: true }, 'runtime', 500);
    expect(store.getByWorkspaceId('ws')).toMatchObject({
      kanbanColumn: 'WORKING',
      doneSince: null,
    });
    store.upsert('ws', { isWorking: false }, 'runtime', 600);
    expect(store.getByWorkspaceId('ws')?.doneSince).toBe(iso(600));
  });

  it('does not treat seeding as a move into Done', () => {
    const { store } = createStore();
    store.upsert('seeded', seed(false), 'reconciliation', 100);
    expect(store.getByWorkspaceId('seeded')).toMatchObject({ kanbanColumn: 'DONE' });
    expect(store.getByWorkspaceId('seeded')?.doneSince ?? null).toBeNull();
  });

  it('observes and writes a new workspace moving into Done before its first reconciliation', () => {
    const { store, writes } = createStore();
    // A workspace created this session is seeded, partially, by its creation event. Its row
    // stores no Done entry, so the move is written at once.
    store.seedCreated('fresh', { projectId: 'project', status: 'READY', isWorking: true }, 100);
    store.upsert('fresh', { hasHadSessions: true, isWorking: false }, 'runtime', 200);
    expect(store.getByWorkspaceId('fresh')).toMatchObject({
      kanbanColumn: 'DONE',
      doneSince: iso(200),
    });
    expect(writes).toEqual([{ workspaceId: 'fresh', doneSince: iso(200) }]);
    // Reconciliation finds the value it just wrote and leaves it alone.
    store.upsert('fresh', seed(false), 'reconciliation', 300);
    expect(store.restoreDoneSince('fresh', iso(200)).accepted).toBe(false);
    expect(writes).toHaveLength(1);
  });

  it('writes a move seen before the stored value is known once reconciliation restores it', () => {
    const { store, writes } = createStore();
    store.upsert('ws', seed(true), 'event', 100);
    store.upsert('ws', { isWorking: false }, 'runtime', 200);
    expect(writes).toEqual([]);
    expect(store.restoreDoneSince('ws', null).changed).toBe(false);
    expect(writes).toEqual([{ workspaceId: 'ws', doneSince: iso(200) }]);
  });
});

describe('persisted Done entry', () => {
  it('adopts the stored entry after a restart and writes only later changes', () => {
    const { store, writes } = createStore();
    store.upsert('ws', seed(false), 'reconciliation', 100);
    expect(store.restoreDoneSince('ws', iso(50))).toEqual({
      accepted: true,
      changed: true,
      emitted: true,
    });
    expect(store.getByWorkspaceId('ws')?.doneSince).toBe(iso(50));
    expect(writes).toEqual([]);

    // Later passes carry the same stored value and must not override observations.
    expect(store.restoreDoneSince('ws', iso(10)).accepted).toBe(false);
    store.upsert('ws', { isWorking: true }, 'runtime', 200);
    store.upsert('ws', { isWorking: false }, 'runtime', 300);
    store.upsert('ws', { name: 'Rename' }, 'metadata', 400);
    expect(writes).toEqual([
      { workspaceId: 'ws', doneSince: null },
      { workspaceId: 'ws', doneSince: iso(300) },
    ]);
  });

  it('clears a stale stored entry', () => {
    const { store, writes } = createStore();
    store.upsert('working', seed(true), 'reconciliation', 100);
    expect(store.restoreDoneSince('working', iso(50)).changed).toBe(false);
    expect(store.getByWorkspaceId('working')?.doneSince ?? null).toBeNull();
    expect(writes).toEqual([{ workspaceId: 'working', doneSince: null }]);
  });

  it('prefers the stored entry over a move seen while hydrating after a restart', () => {
    const { store, writes } = createStore();
    // An event can create an entry before the first reconciliation fills it in, which then
    // moves it into Done: that is the restart's hydration, not the workspace finishing.
    store.upsert('ws', { projectId: 'project', status: 'READY', isWorking: true }, 'event', 100);
    store.upsert('ws', seed(false), 'reconciliation', 200);
    expect(store.getByWorkspaceId('ws')?.doneSince).toBe(iso(200));
    expect(store.restoreDoneSince('ws', iso(50)).changed).toBe(true);
    expect(store.getByWorkspaceId('ws')?.doneSince).toBe(iso(50));
    expect(writes).toEqual([]);
  });

  it('leaves an unknown entry unknown and restores again after removal', () => {
    const { store, writes } = createStore();
    expect(store.restoreDoneSince('missing', iso(50)).accepted).toBe(false);
    store.upsert('ws', seed(false), 'reconciliation', 100);
    store.restoreDoneSince('ws', null);
    expect(store.getByWorkspaceId('ws')?.doneSince ?? null).toBeNull();
    store.remove('ws', 150);
    store.upsert('ws', seed(false), 'reconciliation', 200);
    expect(store.restoreDoneSince('ws', iso(60)).changed).toBe(true);
    expect(writes).toEqual([]);
  });
});
