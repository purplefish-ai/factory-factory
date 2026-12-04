import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSnapshotToWorkspace } from '@/client/data/snapshot-to-workspace';
import { workspaceAttentionEvents } from '@/client/lib/workspace-attention-events';
import type { UseWebSocketTransportOptions } from '@/hooks/use-websocket-transport';
import {
  makeWorkspaceSnapshotEntry as makeEntry,
  makeCompleteWorkspaceSnapshotEntry as complete,
} from '@/test-utils/workspace-snapshot';
import { useProjectSnapshotSync } from './use-project-snapshot-sync';

const { mockToastError } = vi.hoisted(() => ({ mockToastError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: mockToastError } }));

// =============================================================================
// Mocks (vi.mock calls are hoisted above imports by vitest)
// =============================================================================

// Mock React hooks to be simple pass-throughs (avoids needing a React rendering context)
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useCallback: (fn: (...args: never[]) => unknown) => fn,
    useRef: <T>(value: T) => ({ current: value }),
    useMemo: <T>(factory: () => T) => factory(),
    useEffect: (effect: () => unknown) => {
      effect();
    },
  };
});

// Capture the options passed to useWebSocketTransport
let capturedOptions: UseWebSocketTransportOptions | null = null;

vi.mock('@/hooks/use-websocket-transport', () => ({
  useWebSocketTransport: (opts: UseWebSocketTransportOptions) => {
    capturedOptions = opts;
    return { connected: true, send: vi.fn(), reconnect: vi.fn() };
  },
}));

const mockSetData = vi.fn();
const mockGetData = vi.fn();
const mockWorkspaceGetSetData = vi.fn();
const mockListInvalidate = vi.fn();
const mockWorkspaceGetInvalidate = vi.fn();
const mockWorkspaceGetReset = vi.fn();
const mockQueryInvalidate = vi.fn();
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    resetQueries: mockWorkspaceGetReset,
    getQueriesData: () => [],
    cancelQueries: () => Promise.resolve(),
    invalidateQueries: mockQueryInvalidate,
    setQueryData: (key: readonly [readonly string[], { input: unknown }], updater: unknown) =>
      key[0][1] === 'get'
        ? mockWorkspaceGetSetData(key[1].input, updater)
        : mockSetData(key[1].input, updater),
  }),
}));
vi.mock('@trpc/react-query', () => ({
  getQueryKey: (_procedure: unknown, input: unknown, type: string) => [
    [
      'workspace',
      typeof input === 'object' && input !== null && 'projectId' in input
        ? 'listForProject'
        : 'get',
    ],
    { input, type },
  ],
}));
const mockGlobalDispatchEvent = vi.fn();
// Metadata repairs join a list read already in flight instead of cancelling it.
const joinListRead = [{ projectId: 'proj-1' }, undefined, { cancelRefetch: false }] as const;

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    workspace: { get: {}, listForProject: {} },
    useUtils: () => ({
      workspace: {
        listForProject: {
          setData: mockSetData,
          getData: mockGetData,
          invalidate: mockListInvalidate,
        },
        get: {
          setData: mockWorkspaceGetSetData,
          invalidate: mockWorkspaceGetInvalidate,
        },
      },
    }),
  },
}));

// =============================================================================
// Tests
// =============================================================================

describe('useProjectSnapshotSync', () => {
  beforeEach(() => {
    capturedOptions = null;
    mockSetData.mockReset();
    mockGetData.mockReset();
    // Most tests exercise the default 'ws-1' entry from makeEntry() and don't
    // care about the unknown-workspace invalidation this file also covers, so
    // seed the cache with that id by default. Tests that specifically exercise
    // an unknown workspace use a different id ('ws-new') that isn't seeded here.
    mockGetData.mockReturnValue({
      workspaces: [
        { ...projectSnapshotToWorkspace(makeEntry()), worktreePath: '/tmp/existing-worktree' },
      ],
      reviewCount: 0,
    });
    mockWorkspaceGetSetData.mockReset();
    mockWorkspaceGetReset.mockReset();
    mockWorkspaceGetReset.mockResolvedValue(undefined);
    // Real tRPC `invalidate` returns a promise; the repair path chains .catch()
    // onto it to release its guard when a refetch fails.
    mockListInvalidate.mockReset();
    mockListInvalidate.mockResolvedValue(undefined);
    mockWorkspaceGetInvalidate.mockClear();
    mockQueryInvalidate.mockReset();
    mockQueryInvalidate.mockResolvedValue(undefined);
    mockGlobalDispatchEvent.mockClear();
    vi.stubGlobal('dispatchEvent', mockGlobalDispatchEvent);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([true, false])(
    'keeps HTTP fallback for a bounded snapshot error (project ID included=%s)',
    (includeProjectId) => {
      useProjectSnapshotSync('proj-1');
      mockListInvalidate.mockClear();
      const message = 'Project snapshot exceeds WEBSOCKET_MAX_FRAME_BYTES';
      capturedOptions?.onMessage?.({
        type: 'snapshot_error',
        ...(includeProjectId ? { projectId: 'proj-1' } : {}),
        code: 'FRAME_TOO_LARGE',
        message,
      });
      expect(mockToastError).toHaveBeenCalledWith(message);
      expect(mockListInvalidate).toHaveBeenCalledExactlyOnceWith({ projectId: 'proj-1' });
      expect(mockSetData).not.toHaveBeenCalled();
    }
  );

  it('sets URL to null when projectId is undefined', () => {
    useProjectSnapshotSync(undefined);
    expect(capturedOptions?.url).toBeNull();
  });

  it('builds a WebSocket URL when projectId is provided', () => {
    useProjectSnapshotSync('proj-1');
    expect(capturedOptions?.url).toContain('/snapshots');
    expect(capturedOptions?.url).toContain('projectId=proj-1');
  });

  it('uses drop queue policy', () => {
    useProjectSnapshotSync('proj-1');
    expect(capturedOptions?.queuePolicy).toBe('drop');
  });

  // ===========================================================================
  // Project workspace list cache (workspace.listForProject) — the one list the
  // sidebar and the Kanban board both read.
  // ===========================================================================

  describe('snapshot_full message', () => {
    it('calls setData with mapped entries and preserves reviewCount from prev when omitted', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1', name: 'alpha' });
      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [entry],
      });

      expect(mockSetData).toHaveBeenCalledTimes(1);
      const [inputKey, updater] = mockSetData.mock.calls[0]!;
      expect(inputKey).toEqual({ projectId: 'proj-1' });

      // Invoke the updater with a previous value that has reviewCount
      const result = updater({ workspaces: [], reviewCount: 5 });
      expect(result.workspaces).toHaveLength(1);
      expect(result.workspaces[0].id).toBe('ws-1');
      expect(result.workspaces[0].name).toBe('alpha');
      expect(result.reviewCount).toBe(5);
    });

    it('uses reviewCount from the snapshot_full message when provided', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [],
        reviewCount: 9,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater({ workspaces: [], reviewCount: 5 });
      expect(result.reviewCount).toBe(9);
      expect(result.workspaces).toHaveLength(0);
    });

    it('preserves existing DB-only fields while taking snapshot fields', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1', name: 'snapshot-name' });
      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [entry],
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater({
        workspaces: [{ id: 'ws-1', githubIssueNumber: 42, name: 'stale-name' }],
        reviewCount: 0,
      });
      expect(result.workspaces[0].githubIssueNumber).toBe(42);
      expect(result.workspaces[0].name).toBe('snapshot-name');
    });

    it('defaults reviewCount to 0 when no prev exists', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [],
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater(undefined);
      expect(result.reviewCount).toBe(0);
      expect(result.workspaces).toHaveLength(0);
    });
  });

  describe('snapshot_changed message', () => {
    it('replaces an existing workspace (upsert)', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1', name: 'updated-name' });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry,
      });

      expect(mockSetData).toHaveBeenCalledTimes(1);
      const [inputKey, updater] = mockSetData.mock.calls[0]!;
      expect(inputKey).toEqual({ projectId: 'proj-1' });

      const prev = {
        workspaces: [
          { id: 'ws-1', name: 'old-name' },
          { id: 'ws-2', name: 'other' },
        ],
        reviewCount: 3,
      };
      const result = updater(prev);
      expect(result.workspaces).toHaveLength(2);
      expect(result.workspaces[0].name).toBe('updated-name');
      expect(result.workspaces[1].name).toBe('other');
      expect(result.reviewCount).toBe(3);
    });

    it('updates reviewCount from the snapshot_changed message when provided', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1' });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry,
        reviewCount: 4,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater({
        workspaces: [{ id: 'ws-1', name: 'existing' }],
        reviewCount: 8,
      });
      expect(result.reviewCount).toBe(4);
      expect(result.workspaces).toHaveLength(1);
    });

    it('does not overwrite existing DB-only fields during upsert', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1' });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater({
        workspaces: [{ id: 'ws-1', name: 'old', githubIssueNumber: 42 }],
        reviewCount: 0,
      });
      expect(result.workspaces[0].githubIssueNumber).toBe(42);
    });

    it('appends a new workspace when not found', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-new', name: 'new-workspace' });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-new',
        entry,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const prev = {
        workspaces: [{ id: 'ws-1', name: 'existing' }],
        reviewCount: 1,
      };
      const result = updater(prev);
      expect(result.workspaces).toHaveLength(2);
      expect(result.workspaces[1].name).toBe('new-workspace');
      expect(result.reviewCount).toBe(1);
    });

    it('handles null prev by creating a single-workspace list', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      const entry = makeEntry({ workspaceId: 'ws-1' });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater(undefined);
      expect(result.workspaces).toHaveLength(1);
      expect(result.workspaces[0].githubIssueNumber).toBeNull();
      expect(result.reviewCount).toBe(0);
    });
  });

  describe('snapshot_removed message', () => {
    it('filters out the removed workspace', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_removed',
        workspaceId: 'ws-1',
      });

      expect(mockSetData).toHaveBeenCalledTimes(1);
      const [inputKey, updater] = mockSetData.mock.calls[0]!;
      expect(inputKey).toEqual({ projectId: 'proj-1' });

      const prev = {
        workspaces: [
          { id: 'ws-1', name: 'gone' },
          { id: 'ws-2', name: 'stays' },
        ],
        reviewCount: 7,
      };
      const result = updater(prev);
      expect(result.workspaces).toHaveLength(1);
      expect(result.workspaces[0].name).toBe('stays');
      expect(result.reviewCount).toBe(7);
    });

    it('updates reviewCount from the snapshot_removed message when provided', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_removed',
        workspaceId: 'ws-1',
        reviewCount: 2,
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater({
        workspaces: [{ id: 'ws-1', name: 'gone' }],
        reviewCount: 7,
      });
      expect(result.reviewCount).toBe(2);
      expect(result.workspaces).toHaveLength(0);
    });

    it('returns prev unchanged when prev is null', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_removed',
        workspaceId: 'ws-1',
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater(undefined);
      expect(result).toBeUndefined();
    });
  });

  // ===========================================================================
  // Board membership is a client-side selector, not a second cache
  // ===========================================================================

  describe('workspaces the board excludes', () => {
    it('keeps an entry with a null kanbanColumn in the shared list', () => {
      // A null column means the board does not show the workspace (it is
      // archiving). The sidebar still does, so the entry stays in the one
      // cache and the board filters it out when it renders.
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [
          makeEntry({ workspaceId: 'ws-1', kanbanColumn: 'WORKING' }),
          makeEntry({ workspaceId: 'ws-2', kanbanColumn: null }),
        ],
      });

      const [, updater] = mockSetData.mock.calls[0]!;
      const result = updater(undefined);
      expect(result.workspaces.map((w: { id: string }) => w.id)).toEqual(['ws-1', 'ws-2']);
      expect(result.workspaces[1].kanbanColumn).toBeNull();
    });
  });

  // ===========================================================================
  // Workspace detail cache tests (workspace.get)
  // ===========================================================================

  describe('workspace.get cache updates', () => {
    it('snapshot_full updates workspace.get cache entries', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1' }), makeEntry({ workspaceId: 'ws-2' })],
      });

      expect(mockWorkspaceGetSetData).toHaveBeenCalledTimes(2);
      expect(mockWorkspaceGetSetData).toHaveBeenNthCalledWith(
        1,
        { id: 'ws-1' },
        expect.any(Function)
      );
      expect(mockWorkspaceGetSetData).toHaveBeenNthCalledWith(
        2,
        { id: 'ws-2' },
        expect.any(Function)
      );
    });

    it('snapshot_changed updates the workspace.get cache entry', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry({ workspaceId: 'ws-1', prCiStatus: 'PENDING' }),
      });

      expect(mockWorkspaceGetSetData).toHaveBeenCalledTimes(1);
      expect(mockWorkspaceGetSetData).toHaveBeenCalledWith({ id: 'ws-1' }, expect.any(Function));
    });

    it('snapshot_removed resets the exact workspace.get cache entry', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_removed',
        workspaceId: 'ws-1',
      });

      expect(mockWorkspaceGetSetData).not.toHaveBeenCalled();
      expect(mockWorkspaceGetReset).toHaveBeenCalledExactlyOnceWith({
        queryKey: [['workspace', 'get'], { input: { id: 'ws-1' }, type: 'query' }],
        exact: true,
      });
    });
  });

  // ===========================================================================
  // Merge strategy: deltas are pure patches, reconnect baseline heals
  // ===========================================================================

  function expectNoInvalidations(): void {
    expect(mockListInvalidate).not.toHaveBeenCalled();
    expect(mockWorkspaceGetInvalidate).not.toHaveBeenCalled();
    expect(mockQueryInvalidate).not.toHaveBeenCalled();
  }

  describe('complete-summary repair retirement', () => {
    it.each(['snapshot_full', 'snapshot_changed'] as const)(
      'skips unknown-row and READY path repairs for complete %s rows',
      (type) => {
        useProjectSnapshotSync('proj-1');
        mockGetData.mockReturnValue({ workspaces: [], reviewCount: 0 });
        const snapshot = complete({ workspaceId: 'complete-new', worktreePath: null });
        capturedOptions!.onMessage!(
          type === 'snapshot_full'
            ? { type, projectId: 'proj-1', entries: [snapshot] }
            : { type, workspaceId: snapshot.workspaceId, entry: snapshot }
        );
        expect(mockListInvalidate).not.toHaveBeenCalled();
        mockGetData.mockReturnValue({
          workspaces: [projectSnapshotToWorkspace(snapshot)],
          reviewCount: 0,
        });
        capturedOptions!.onMessage!({
          type: 'snapshot_changed',
          workspaceId: snapshot.workspaceId,
          entry: snapshot,
        });
        expect(mockListInvalidate).not.toHaveBeenCalled();
      }
    );

    it('repairs only legacy introductions within a mixed complete baseline', () => {
      useProjectSnapshotSync('proj-1');
      mockGetData.mockReturnValue({ workspaces: [], reviewCount: 0 });
      capturedOptions!.onMessage!({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [complete({ workspaceId: 'complete' }), makeEntry({ workspaceId: 'legacy' })],
      });
      expect(mockListInvalidate).toHaveBeenCalledTimes(1);
    });

    it('retains retry for incomplete unversioned entries', async () => {
      useProjectSnapshotSync('proj-1');
      mockGetData.mockReturnValue({ workspaces: [], reviewCount: 0 });
      mockListInvalidate.mockRejectedValueOnce(new Error('transient'));
      const {
        worktreePath: _missing,
        summaryVersion: _version,
        ...snapshot
      } = complete({ workspaceId: 'incomplete' });
      const message = {
        type: 'snapshot_changed' as const,
        workspaceId: snapshot.workspaceId,
        entry: snapshot,
      };
      capturedOptions!.onMessage!(message);
      await Promise.resolve();
      capturedOptions!.onMessage!(message);
      expect(mockListInvalidate).toHaveBeenCalledTimes(2);
    });
  });

  // A failed repair read rejects, so its rows are released rather than read again at once.
  const repairListRead = [
    joinListRead[0],
    undefined,
    { ...joinListRead[2], throwOnError: true },
  ] as const;

  describe('cache invalidation strategy', () => {
    it('snapshot_changed and snapshot_removed do not invalidate caches for a known workspace', () => {
      // Seed the list cache with the entry's workspace id so it is already
      // known and already provisioned; ordinary deltas do not invalidate it.
      // Unknown workspaces and missing worktree paths are covered below.
      mockGetData.mockReturnValue({
        workspaces: [
          { ...projectSnapshotToWorkspace(makeEntry()), worktreePath: '/tmp/existing-worktree' },
        ],
        reviewCount: 0,
      });
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry(),
      });
      onMessage({
        type: 'snapshot_removed',
        workspaceId: 'ws-1',
      });

      expectNoInvalidations();
    });

    it.each(['snapshot_changed', 'snapshot_full'] as const)(
      'refetches the actual worktree path when %s makes a known workspace ready',
      async (type) => {
        let cache = {
          workspaces: [projectSnapshotToWorkspace(makeEntry({ status: 'NEW' }))],
          reviewCount: 0,
        };
        mockGetData.mockImplementation(() => cache);
        mockSetData.mockImplementation((_key, updater) => {
          cache = updater(cache);
        });
        let finishRefetch!: () => void;
        mockListInvalidate.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finishRefetch = () => {
                cache = {
                  ...cache,
                  workspaces: cache.workspaces.map((workspace) => ({
                    ...workspace,
                    worktreePath: '/actual/provisioned/worktree',
                  })),
                };
                resolve();
              };
            })
        );
        useProjectSnapshotSync('proj-1');
        const onMessage = capturedOptions!.onMessage!;
        const ready = makeEntry({ status: 'READY' });
        onMessage(
          type === 'snapshot_full'
            ? { type, projectId: 'proj-1', entries: [ready] }
            : { type, workspaceId: 'ws-1', entry: ready }
        );
        expect(cache.workspaces[0]).toMatchObject({ status: 'READY', worktreePath: null });
        expect(mockListInvalidate).toHaveBeenCalledWith(...repairListRead);
        onMessage({ type: 'snapshot_changed', workspaceId: 'ws-1', entry: ready });
        expect(mockListInvalidate).toHaveBeenCalledTimes(1);
        finishRefetch();
        await Promise.resolve();
        expect(cache.workspaces[0]?.worktreePath).toBe('/actual/provisioned/worktree');
      }
    );

    it('retries a worktree-path repair when invalidation rejects', async () => {
      let cache = {
        workspaces: [projectSnapshotToWorkspace(makeEntry({ status: 'NEW' }))],
        reviewCount: 0,
      };
      mockGetData.mockImplementation(() => cache);
      mockSetData.mockImplementation((_key, updater) => {
        cache = updater(cache);
      });
      mockListInvalidate.mockImplementationOnce(() => Promise.reject(new Error('network')));
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;
      const message = {
        type: 'snapshot_changed' as const,
        workspaceId: 'ws-1',
        entry: makeEntry({ status: 'READY' }),
      };
      onMessage(message);
      await Promise.resolve();
      await Promise.resolve();
      onMessage(message);
      expect(mockListInvalidate).toHaveBeenCalledTimes(2);
    });

    it('reads once more, then releases the repair, when a joined read lacks the worktree path', async () => {
      let cache = {
        workspaces: [projectSnapshotToWorkspace(makeEntry({ status: 'NEW' }))],
        reviewCount: 0,
      };
      mockGetData.mockImplementation(() => cache);
      mockSetData.mockImplementation((_key, updater) => {
        cache = updater(cache);
      });
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;
      const message = {
        type: 'snapshot_changed' as const,
        workspaceId: 'ws-1',
        entry: makeEntry({ status: 'READY' }),
      };
      onMessage(message);
      // The joined read predates the path, so one fresh read follows it.
      await vi.waitFor(() => expect(mockListInvalidate).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockListInvalidate).toHaveBeenCalledTimes(2);
      // Neither read had the path, so a later message may try again.
      onMessage(message);
      expect(mockListInvalidate).toHaveBeenCalledTimes(3);
    });

    it('invalidates the project list once when snapshot_changed introduces an unknown workspace', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-new',
        entry: makeEntry({ workspaceId: 'ws-new' }),
      });
      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-new',
        entry: makeEntry({ workspaceId: 'ws-new' }),
      });

      expect(mockListInvalidate).toHaveBeenCalledTimes(1);
      expect(mockListInvalidate).toHaveBeenCalledWith(...repairListRead);
    });

    it('invalidates when snapshot_full introduces a workspace the cache has never seen', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-new' })],
      });

      expect(mockListInvalidate).toHaveBeenCalledWith(...repairListRead);
    });

    it('the initial snapshot_full baseline does not invalidate caches', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });

      expectNoInvalidations();
    });

    it('heals the workspace caches on every baseline after a project&apos;s first', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });
      expectNoInvalidations();

      // A later baseline follows a gap (reconnect or project switch) during
      // which deltas were dropped, so it must heal.
      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });

      expect(mockWorkspaceGetInvalidate).not.toHaveBeenCalled();
      expect(mockQueryInvalidate).toHaveBeenCalledTimes(1);
      expect(mockQueryInvalidate).toHaveBeenCalledWith(
        {
          queryKey: [['workspace', 'get'], { input: undefined, type: 'query' }],
          predicate: expect.any(Function),
        },
        { cancelRefetch: false }
      );
      // The legacy entry lacks list metadata, so the list is read as well.
      expect(mockListInvalidate).toHaveBeenCalledTimes(1);
      expect(mockListInvalidate).toHaveBeenCalledWith(...joinListRead);

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });
      expect(mockQueryInvalidate).toHaveBeenCalledTimes(2);
      expect(mockListInvalidate).toHaveBeenCalledTimes(2);
    });

    it('ignores a foreign baseline without changing current project baseline history', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });

      // Another project's first baseline neither heals nor counts as proj-1's.
      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-2',
        entries: [],
      });
      expectNoInvalidations();
      expect(mockSetData).toHaveBeenCalledTimes(1);

      // Returning to proj-1 (its second baseline) heals proj-1 only; its legacy
      // entry needs list metadata.
      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry()],
      });
      expect(mockListInvalidate).toHaveBeenCalledTimes(1);
      expect(mockListInvalidate).toHaveBeenCalledWith(...joinListRead);
    });

    it('heals only detail after a later baseline whose entries are all complete', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;
      const baseline = {
        type: 'snapshot_full' as const,
        projectId: 'proj-1',
        entries: [complete({ workspaceId: 'ws-1' })],
        reviewCount: 0,
      };
      onMessage(baseline);
      onMessage(baseline);
      expect(mockQueryInvalidate).toHaveBeenCalledTimes(1);
      expect(mockListInvalidate).not.toHaveBeenCalled();
    });

    it('heals the list after a later baseline with one legacy entry among complete ones', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;
      const baseline = {
        type: 'snapshot_full' as const,
        projectId: 'proj-1',
        entries: [
          complete({ workspaceId: 'ws-2' }),
          makeEntry(),
          complete({ workspaceId: 'ws-3' }),
        ],
        reviewCount: 0,
      };
      onMessage(baseline);
      mockListInvalidate.mockClear();
      onMessage(baseline);
      expect(mockListInvalidate).toHaveBeenCalledExactlyOnceWith(...joinListRead);
    });
  });

  // ===========================================================================
  // In-flight ratchet toggle overrides
  // ===========================================================================

  describe('unknown-workspace repair failure', () => {
    it('releases the guard so a later message can retry a failed repair', async () => {
      // Marking before the refetch collapses a burst of messages into one
      // request. If that request fails and the mark stayed, the workspace's
      // issue-link fields would stay null forever and its issue would sit in
      // Todo next to the board card.
      mockListInvalidate.mockRejectedValueOnce(new Error('network'));
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-new',
        entry: { ...makeEntry(), workspaceId: 'ws-new' },
      });
      await Promise.resolve();
      await Promise.resolve();

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-new',
        entry: { ...makeEntry(), workspaceId: 'ws-new' },
      });

      expect(mockListInvalidate).toHaveBeenCalledTimes(2);
    });
  });

  describe('workspace attention events for pending requests', () => {
    it('does not dispatch attention during snapshot_full hydration', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'plan_approval' })],
      });

      expect(mockGlobalDispatchEvent).not.toHaveBeenCalled();
    });

    it('dispatches attention on null to pending transition', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1', pendingRequestType: null })],
      });

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'user_question' }),
      });

      expect(mockGlobalDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockGlobalDispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: workspaceAttentionEvents.name,
          detail: { workspaceId: 'ws-1' },
        })
      );
    });

    it('dispatches attention on null to generic permission_request transition', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1', pendingRequestType: null })],
      });

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'permission_request' }),
      });

      expect(mockGlobalDispatchEvent).toHaveBeenCalledTimes(1);
      expect(mockGlobalDispatchEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: workspaceAttentionEvents.name,
          detail: { workspaceId: 'ws-1' },
        })
      );
    });

    it('does not dispatch attention when pending type remains unchanged', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'plan_approval' })],
      });

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'plan_approval' }),
      });

      expect(mockGlobalDispatchEvent).not.toHaveBeenCalled();
    });

    it('does not dispatch attention when pending request clears', () => {
      useProjectSnapshotSync('proj-1');
      const onMessage = capturedOptions!.onMessage!;

      onMessage({
        type: 'snapshot_full',
        projectId: 'proj-1',
        entries: [makeEntry({ workspaceId: 'ws-1', pendingRequestType: 'plan_approval' })],
      });

      onMessage({
        type: 'snapshot_changed',
        workspaceId: 'ws-1',
        entry: makeEntry({ workspaceId: 'ws-1', pendingRequestType: null }),
      });

      expect(mockGlobalDispatchEvent).not.toHaveBeenCalled();
    });
  });
});
