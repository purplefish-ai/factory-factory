import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnapshotUpdateInput, WorkspaceSnapshotEntry } from '@/backend/services/workspace';
import { deriveWorkspaceFlowState } from '@/backend/services/workspace';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import {
  createMockBridges,
  createMockWorkspace,
  createSnapshotEntry,
} from './snapshot-reconciliation.test-helpers';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const mockFindAllNonArchived = vi.fn();
const mockGetWorkspaceGitStats = vi.fn();
const mockUpsert = vi.fn();
const mockGetByWorkspaceId = vi.fn();
const mockGetAllWorkspaceIds = vi.fn().mockReturnValue([]);
const mockRemove = vi.fn();
const mockLoggerWarn = vi.fn();
const mockLoggerInfo = vi.fn();
const mockLoggerError = vi.fn();

vi.mock('@/backend/services/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backend/services/workspace')>();
  return {
    ...actual,
    workspaceMaintenanceService: {
      findActiveWithSessionsAndProject: (...args: unknown[]) => mockFindAllNonArchived(...args),
    },
    gitOpsService: {
      getWorkspaceGitStats: (...args: unknown[]) => mockGetWorkspaceGitStats(...args),
    },
    workspaceSnapshotStore: {
      upsert: (...args: unknown[]) => mockUpsert(...args),
      getByWorkspaceId: (...args: unknown[]) => mockGetByWorkspaceId(...args),
      getAllWorkspaceIds: () => mockGetAllWorkspaceIds(),
      canAcceptBranchObservation: () => true,
      canAcceptNameObservation: () => true,
      remove: (...args: unknown[]) => mockRemove(...args),
      restoreDoneSince: () => ({ accepted: false, changed: false, emitted: false }),
    },
  };
});

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    info: (...args: unknown[]) => mockLoggerInfo(...args),
    debug: vi.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: (...args: unknown[]) => mockLoggerError(...args),
  }),
}));

vi.mock('@/backend/services/session', () => ({
  sessionLifecycleService: { getRuntimeSnapshot: vi.fn() },
  chatEventForwarderService: { getAllPendingRequests: vi.fn() },
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import {
  detectDrift,
  type ReconciliationBridges,
  SnapshotReconciliationService,
} from './snapshot-reconciliation.orchestrator';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tests: detectDrift (pure function)
// ---------------------------------------------------------------------------

describe('detectDrift', () => {
  it('returns empty array when all fields match', () => {
    const existing = createSnapshotEntry({ status: 'READY', prState: 'OPEN' });
    const authoritative: SnapshotUpdateInput = { status: 'READY', prState: 'OPEN' };

    const result = detectDrift(existing, authoritative);

    expect(result).toEqual([]);
  });

  it('detects workspace field drift', () => {
    const existing = createSnapshotEntry({ status: 'NEW' });
    const authoritative: SnapshotUpdateInput = { status: 'READY' };

    const result = detectDrift(existing, authoritative);

    expect(result).toEqual([
      {
        field: 'status',
        group: 'workspace',
        snapshotValue: 'NEW',
        authoritativeValue: 'READY',
      },
    ]);
  });

  it('detects PR field drift', () => {
    const existing = createSnapshotEntry({
      prState: 'OPEN',
      prCiStatus: 'UNKNOWN',
    });
    const authoritative: SnapshotUpdateInput = {
      prState: 'MERGED',
      prCiStatus: 'SUCCESS',
    };

    const result = detectDrift(existing, authoritative);

    expect(result).toHaveLength(2);
    expect(result).toContainEqual({
      field: 'prState',
      group: 'pr',
      snapshotValue: 'OPEN',
      authoritativeValue: 'MERGED',
    });
    expect(result).toContainEqual({
      field: 'prCiStatus',
      group: 'pr',
      snapshotValue: 'UNKNOWN',
      authoritativeValue: 'SUCCESS',
    });
  });

  it('detects session field drift', () => {
    const existing = createSnapshotEntry({ isWorking: false });
    const authoritative: SnapshotUpdateInput = { isWorking: true };

    const result = detectDrift(existing, authoritative);

    expect(result).toEqual([
      {
        field: 'isWorking',
        group: 'session',
        snapshotValue: false,
        authoritativeValue: true,
      },
    ]);
  });

  it('ignores reordered session summaries', () => {
    const first = {
      sessionId: 'session-1',
      name: 'First',
      workflow: 'followup',
      model: 'claude-sonnet',
      persistedStatus: 'IDLE',
      runtimePhase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-01-03T10:00:00.000Z',
      lastExit: null,
      errorMessage: null,
    } satisfies WorkspaceSnapshotEntry['sessionSummaries'][number];
    const second = {
      ...first,
      sessionId: 'session-2',
      name: 'Second',
      updatedAt: '2026-01-03T11:00:00.000Z',
    } satisfies WorkspaceSnapshotEntry['sessionSummaries'][number];
    const existing = createSnapshotEntry({ sessionSummaries: [first, second] });
    const authoritative: SnapshotUpdateInput = {
      sessionSummaries: [{ ...second }, { ...first }],
    };

    expect(detectDrift(existing, authoritative)).toEqual([]);
  });

  it('ignores reordered PRs while detecting changed PR content', () => {
    const first = {
      id: 'pr-1',
      url: 'https://github.com/org/repo/pull/1',
      number: 1,
      title: 'First',
      headRefName: null,
      baseRefName: null,
      state: 'OPEN',
      reviewState: null,
      ciStatus: 'SUCCESS',
      hasMergeConflict: false,
      syncedAt: null,
    } satisfies NonNullable<WorkspaceSnapshotEntry['prs']>[number];
    const second = { ...first, id: 'pr-2', number: 2 };
    const existing = createSnapshotEntry({ prs: [first, second] });

    expect(detectDrift(existing, { prs: [{ ...second }, { ...first }] })).toEqual([]);
    expect(detectDrift(existing, { prs: [second, { ...first, title: 'Updated' }] })).toEqual([
      expect.objectContaining({ field: 'prs', group: 'pr' }),
    ]);
  });

  it('ignores undefined authoritative fields', () => {
    const existing = createSnapshotEntry({ status: 'NEW', prState: 'OPEN' });
    const authoritative: SnapshotUpdateInput = { status: 'READY' };
    // prState is undefined in authoritative, should not compare it

    const result = detectDrift(existing, authoritative);

    expect(result).toHaveLength(1);
    expect(result[0]?.field).toBe('status');
  });

  it('detects multiple drifts across groups', () => {
    const existing = createSnapshotEntry({
      status: 'NEW',
      prState: 'NONE',
      isWorking: false,
    });
    const authoritative: SnapshotUpdateInput = {
      status: 'READY',
      prState: 'OPEN',
      isWorking: true,
    };

    const result = detectDrift(existing, authoritative);

    expect(result).toHaveLength(3);
    const groups = result.map((d) => d.group);
    expect(groups).toContain('workspace');
    expect(groups).toContain('pr');
    expect(groups).toContain('session');
  });
});

// ---------------------------------------------------------------------------
// Tests: SnapshotReconciliationService
// ---------------------------------------------------------------------------

describe('SnapshotReconciliationService', () => {
  let service: SnapshotReconciliationService;
  let bridges: ReconciliationBridges;

  beforeEach(() => {
    vi.clearAllMocks();
    bridges = createMockBridges();
    service = new SnapshotReconciliationService({
      createLogger: () => ({
        info: (...args: unknown[]) => mockLoggerInfo(...args),
        debug: vi.fn(),
        warn: (...args: unknown[]) => mockLoggerWarn(...args),
        error: (...args: unknown[]) => mockLoggerError(...args),
      }),
      gitOpsService: { getWorkspaceGitStats: mockGetWorkspaceGitStats },
      session: bridges.session,
      workspaceMaintenanceService: {
        findActiveWithSessionsAndProject: mockFindAllNonArchived,
      },
      workspaceSnapshotStore: {
        getAllWorkspaceIds: mockGetAllWorkspaceIds,
        canAcceptBranchObservation: () => true,
        canAcceptNameObservation: vi.fn(() => true),
        getByWorkspaceId: mockGetByWorkspaceId,
        remove: mockRemove,
        restoreDoneSince: () => ({ accepted: false, changed: false, emitted: false }),
        upsert: mockUpsert,
      },
    });

    // Default: no workspaces, no stale entries
    mockFindAllNonArchived.mockResolvedValue([]);
    mockGetAllWorkspaceIds.mockReturnValue([]);
    mockGetByWorkspaceId.mockReturnValue(undefined);
    mockUpsert.mockReturnValue({ accepted: true, changed: true, emitted: true });
    mockRemove.mockReturnValue(true);
  });

  afterEach(async () => {
    await service.stop();
  });

  describe('reconcile()', () => {
    it('isolates runtime snapshot failures while seeding, cleaning stale entries, and refreshing git', async () => {
      const { WorkspaceSnapshotStore } = await vi.importActual<
        typeof import('@/backend/services/workspace')
      >('@/backend/services/workspace');
      const store = new WorkspaceSnapshotStore();
      store.configure({
        deriveFlowState: (input) =>
          deriveWorkspaceFlowState({
            ...input,
            prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
          }),
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      });
      store.upsert('ws-stale', { projectId: 'proj-1' }, 'reconciliation', 1);
      service = new SnapshotReconciliationService({
        createLogger: () => ({
          info: mockLoggerInfo,
          warn: mockLoggerWarn,
          debug: vi.fn(),
          error: vi.fn(),
        }),
        gitOpsService: { getWorkspaceGitStats: mockGetWorkspaceGitStats },
        session: bridges.session,
        workspaceMaintenanceService: { findActiveWithSessionsAndProject: mockFindAllNonArchived },
        workspaceSnapshotStore: store,
      });
      mockFindAllNonArchived.mockResolvedValue([
        createMockWorkspace({ id: 'ws-broken' }),
        createMockWorkspace({ id: 'ws-healthy', agentSessions: [] }),
      ]);
      vi.mocked(bridges.session.getRuntimeSnapshot).mockImplementation(() => {
        throw new Error('runtime unavailable');
      });
      const gitStats = { total: 5, additions: 3, deletions: 2, hasUncommitted: false };
      mockGetWorkspaceGitStats.mockResolvedValue(gitStats);

      const result = await service.reconcile();

      expect(store.getByWorkspaceId('ws-healthy')).toMatchObject({
        name: 'Test Workspace',
        sessionSummaries: [],
        gitStats,
      });
      expect(store.getByWorkspaceId('ws-stale')).toBeUndefined();
      expect(store.getByWorkspaceId('ws-broken')).toBeUndefined();
      expect(result.staleEntriesRemoved).toBe(1);
      expect(result.gitStatsComputed).toBe(1);
      expect(result).toMatchObject({
        workspacesScanned: 2,
        workspacesReconciled: 1,
        workspacesSkipped: 1,
      });
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        'Reconciliation complete',
        expect.objectContaining({
          workspacesScanned: 2,
          workspacesReconciled: 1,
          workspacesSkipped: 1,
        })
      );
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        'Failed to build authoritative fields for workspace',
        { workspaceId: 'ws-broken', error: 'runtime unavailable' }
      );
    });

    it('upserts all non-archived workspaces with authoritative data', async () => {
      const ws1 = createMockWorkspace({ id: 'ws-1' });
      const ws2 = createMockWorkspace({
        id: 'ws-2',
        name: 'Second Workspace',
        worktreePath: null,
      });
      mockFindAllNonArchived.mockResolvedValue([ws1, ws2]);
      mockGetWorkspaceGitStats.mockResolvedValue({
        total: 5,
        additions: 3,
        deletions: 2,
        hasUncommitted: false,
      });

      await service.reconcile();

      expect(mockUpsert).toHaveBeenCalledTimes(3);

      // Verify first workspace's upsert contains correct fields
      const firstCall = mockUpsert.mock.calls[0]!;
      expect(firstCall[0]).toBe('ws-1');
      const fields = firstCall[1]! as SnapshotUpdateInput;
      expect(fields.name).toBe('Test Workspace');
      expect(fields.status).toBe('READY');
      expect(fields.projectId).toBe('proj-1');
      expect(fields.branchName).toBe('feature/test');
      expect(fields.prState).toBe('OPEN');
      expect(fields.ratchetEnabled).toBe(true);

      const { WorkspaceSnapshotStore } = await vi.importActual<
        typeof import('@/backend/services/workspace')
      >('@/backend/services/workspace');
      const snapshotStore = new WorkspaceSnapshotStore();
      snapshotStore.configure({
        deriveFlowState: (input) =>
          deriveWorkspaceFlowState({
            ...input,
            prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
          }),
        deriveSidebarStatus: deriveWorkspaceSidebarStatus,
      });
      snapshotStore.upsert('ws-1', fields, 'reconciliation', 100);
      const snapshot = snapshotStore.getByWorkspaceId('ws-1');
      expect(snapshot).toMatchObject({
        prMonitoring: {
          enabled: true,
          recipientSessionId: 'main',
          bindingRevision: 1,
          pauseReason: 'DELIVERY_FAILED',
          pendingEventCount: 0,
        },
        statusReason: expect.objectContaining({ code: 'PR_DELIVERY_ERROR' }),
        kanbanColumn: 'WAITING',
      });

      // Verify second workspace was also upserted
      const secondCall = mockUpsert.mock.calls[1]!;
      expect(secondCall[0]).toBe('ws-2');
    });

    it('passes pollStartTs to every upsert call (RCNL-03)', async () => {
      const ws1 = createMockWorkspace({ id: 'ws-1', worktreePath: null });
      const ws2 = createMockWorkspace({ id: 'ws-2', worktreePath: null });
      mockFindAllNonArchived.mockResolvedValue([ws1, ws2]);

      const beforeTs = Date.now();
      await service.reconcile();
      const afterTs = Date.now();

      expect(mockUpsert).toHaveBeenCalledTimes(2);

      // Both calls should have the same pollStartTs (4th argument)
      const ts1 = mockUpsert.mock.calls[0]![3] as number;
      const ts2 = mockUpsert.mock.calls[1]![3] as number;
      expect(ts1).toBe(ts2);
      expect(ts1).toBeGreaterThanOrEqual(beforeTs);
      expect(ts1).toBeLessThanOrEqual(afterTs);

      // Source should be 'reconciliation'
      expect(mockUpsert.mock.calls[0]![2]).toBe('reconciliation');
      expect(mockUpsert.mock.calls[1]![2]).toBe('reconciliation');
    });

    it('computes git stats only for workspaces with worktreePath', async () => {
      const wsWithPath = createMockWorkspace({
        id: 'ws-1',
        worktreePath: '/path/to/worktree',
      });
      const wsWithoutPath = createMockWorkspace({
        id: 'ws-2',
        worktreePath: null,
      });
      mockFindAllNonArchived.mockResolvedValue([wsWithPath, wsWithoutPath]);
      mockGetWorkspaceGitStats.mockResolvedValue({
        total: 5,
        additions: 3,
        deletions: 2,
        hasUncommitted: false,
      });

      await service.reconcile();

      expect(mockGetWorkspaceGitStats).toHaveBeenCalledTimes(1);
      expect(mockGetWorkspaceGitStats).toHaveBeenCalledWith('/path/to/worktree', 'main');
    });

    it('uses project defaultBranch for git stats', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: '/path/to/worktree',
        project: { defaultBranch: 'develop' },
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);
      mockGetWorkspaceGitStats.mockResolvedValue({
        total: 1,
        additions: 1,
        deletions: 0,
        hasUncommitted: false,
      });

      await service.reconcile();

      expect(mockGetWorkspaceGitStats).toHaveBeenCalledWith('/path/to/worktree', 'develop');
    });

    it('handles git stats errors gracefully', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: '/path/to/worktree',
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);
      mockGetWorkspaceGitStats.mockRejectedValue(new Error('git error'));

      const result = await service.reconcile();

      // Should not throw, gitStats should be null
      expect(result.gitStatsComputed).toBe(0);
      const upsertFields = mockUpsert.mock.calls[1]![1] as SnapshotUpdateInput;
      expect(upsertFields.gitStats).toBeNull();
    });

    it('detects drift for existing entries (RCNL-04)', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        status: 'READY',
        worktreePath: null,
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      // Existing entry has different status
      mockGetByWorkspaceId.mockReturnValue(createSnapshotEntry({ status: 'NEW' }));

      await service.reconcile();

      // logger.warn should have been called with drift info
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        'Snapshot drift detected',
        expect.objectContaining({
          workspaceId: 'ws-1',
          driftCount: expect.any(Number),
          drifts: expect.arrayContaining([expect.objectContaining({ field: 'status' })]),
        })
      );
    });

    it('skips drift detection for new entries (no log spam on first run)', async () => {
      const ws = createMockWorkspace({ id: 'ws-1', worktreePath: null });
      mockFindAllNonArchived.mockResolvedValue([ws]);
      mockGetByWorkspaceId.mockReturnValue(undefined);

      await service.reconcile();

      expect(mockLoggerWarn).not.toHaveBeenCalled();
    });

    it('removes stale entries not in DB', async () => {
      // DB has only ws-1
      mockFindAllNonArchived.mockResolvedValue([
        createMockWorkspace({ id: 'ws-1', worktreePath: null }),
      ]);

      // Store has ws-1 and ws-2 (ws-2 is stale)
      mockGetAllWorkspaceIds.mockReturnValue(['ws-1', 'ws-2']);

      const result = await service.reconcile();

      expect(mockRemove).toHaveBeenCalledWith('ws-2');
      expect(mockRemove).toHaveBeenCalledTimes(1);
      expect(result.staleEntriesRemoved).toBe(1);
    });

    it('computes lastActivityAt from session timestamps', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-1',
            name: 'Chat 1',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date('2026-01-03T10:00:00Z'),
          },
          {
            id: 'cs-2',
            name: 'Chat 2',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date('2026-01-03T14:00:00Z'),
          },
        ],
        terminalSessions: [{ id: 'ts-1', updatedAt: new Date('2026-01-03T12:00:00Z') }],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      // Latest session date is cs-2 at 14:00:00Z
      expect(upsertFields.lastActivityAt).toBe('2026-01-03T14:00:00.000Z');
    });

    it.each([
      { dates: ['invalid', '2026-01-03T14:00:00Z'], expected: '2026-01-03T14:00:00.000Z' },
      { dates: ['invalid'], expected: null },
      { dates: [], expected: null },
    ])('reconciles last activity with session dates $dates', async ({ dates, expected }) => {
      mockFindAllNonArchived.mockResolvedValue([
        createMockWorkspace({
          worktreePath: null,
          agentSessions: [],
          terminalSessions: dates.map((date, index) => ({
            id: `terminal-${index}`,
            updatedAt: new Date(date),
          })),
        }),
      ]);

      const result = await service.reconcile();

      expect(result.workspacesSkipped).toBe(0);
      expect(mockUpsert).toHaveBeenCalledWith(
        'ws-1',
        expect.objectContaining({ lastActivityAt: expected }),
        'reconciliation',
        expect.any(Number)
      );
    });

    it('computes pendingRequestType from session bridges', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-1',
            name: 'Chat 1',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
        ],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      const identity = { requestId: 'review', timestamp: '2026-01-02T00:00:00Z' };
      const pendingRequests = new Map([['cs-1', { ...identity, toolName: 'ExitPlanMode' }]]);
      vi.mocked(bridges.session.getAllPendingRequests).mockReturnValue(pendingRequests);

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.pendingRequestType).toBe('plan_approval');
      expect(upsertFields.sessionSummaries?.[0]?.pendingTarget).toEqual({
        ...identity,
        delivery: 'blocking',
        preview: null,
      });
    });

    it('maps non-question permissions to permission_request', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-1',
            name: 'Chat 1',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
        ],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      const pendingRequests = new Map([['cs-1', { toolName: 'RequestPermission' }]]);
      vi.mocked(bridges.session.getAllPendingRequests).mockReturnValue(pendingRequests);

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.pendingRequestType).toBe('permission_request');
    });

    it('prioritizes AskUserQuestion over generic permissions when both are pending', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-permission',
            name: 'Permission Session',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
          {
            id: 'cs-question',
            name: 'Question Session',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
        ],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      const pendingRequests = new Map([
        ['cs-permission', { toolName: 'RequestPermission' }],
        [
          'cs-question',
          { toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which approach?' }] } },
        ],
      ]);
      vi.mocked(bridges.session.getAllPendingRequests).mockReturnValue(pendingRequests);

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.pendingRequestType).toBe('user_question');
    });

    it('prioritizes ExitPlanMode over question and generic permissions', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-permission',
            name: 'Permission Session',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
          {
            id: 'cs-question',
            name: 'Question Session',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
          {
            id: 'cs-plan',
            name: 'Plan Session',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'IDLE',
            updatedAt: new Date(),
          },
        ],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);

      const pendingRequests = new Map([
        ['cs-permission', { toolName: 'RequestPermission' }],
        [
          'cs-question',
          { toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which approach?' }] } },
        ],
        ['cs-plan', { toolName: 'ExitPlanMode' }],
      ]);
      vi.mocked(bridges.session.getAllPendingRequests).mockReturnValue(pendingRequests);

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.pendingRequestType).toBe('plan_approval');
    });

    it('includes sessionSummaries derived from runtime snapshots', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);
      vi.mocked(bridges.session.getRuntimeSnapshot).mockReturnValue({
        phase: 'running',
        processState: 'alive',
        activity: 'WORKING',
        updatedAt: '2026-01-03T15:00:00.000Z',
      });

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.sessionSummaries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId: 'cs-1',
            runtimePhase: 'running',
            activity: 'WORKING',
          }),
        ])
      );
      expect(upsertFields.isWorking).toBe(true);
    });

    it('does not treat stale persisted RUNNING sessions as working after restart', async () => {
      const ws = createMockWorkspace({
        id: 'ws-1',
        worktreePath: null,
        agentSessions: [
          {
            id: 'cs-stale',
            name: 'Stale Chat',
            workflow: 'followup',
            model: 'claude-sonnet',
            status: 'RUNNING',
            updatedAt: new Date('2026-01-03T15:00:00.000Z'),
          },
        ],
      });
      mockFindAllNonArchived.mockResolvedValue([ws]);
      vi.mocked(bridges.session.getRuntimeSnapshot).mockReturnValue({
        phase: 'idle',
        processState: 'stopped',
        activity: 'IDLE',
        updatedAt: '2026-01-03T15:00:00.000Z',
      });

      await service.reconcile();

      const upsertFields = mockUpsert.mock.calls[0]![1] as SnapshotUpdateInput;
      expect(upsertFields.sessionSummaries).toEqual([
        expect.objectContaining({
          sessionId: 'cs-stale',
          persistedStatus: 'RUNNING',
          runtimePhase: 'idle',
          activity: 'IDLE',
        }),
      ]);
      expect(upsertFields.isWorking).toBe(false);
    });

    it('returns ReconciliationResult with correct counts', async () => {
      const ws1 = createMockWorkspace({
        id: 'ws-1',
        worktreePath: '/path/1',
      });
      const ws2 = createMockWorkspace({
        id: 'ws-2',
        worktreePath: null,
      });
      mockFindAllNonArchived.mockResolvedValue([ws1, ws2]);
      mockGetWorkspaceGitStats.mockResolvedValue({
        total: 5,
        additions: 3,
        deletions: 2,
        hasUncommitted: false,
      });

      // ws-1 has existing entry with drift
      mockGetByWorkspaceId.mockImplementation((id: string) => {
        if (id === 'ws-1') {
          return createSnapshotEntry({ status: 'NEW' });
        }
        return undefined;
      });

      // One stale entry (ws-stale)
      mockGetAllWorkspaceIds.mockReturnValue(['ws-1', 'ws-2', 'ws-stale']);

      const result = await service.reconcile();

      expect(result.workspacesScanned).toBe(2);
      expect(result.workspacesChanged).toBe(2);
      expect(result.deltasEmitted).toBe(4);
      expect(result.workspacesReconciled).toBe(2);
      expect(result.driftsDetected).toBeGreaterThan(0);
      expect(result.staleEntriesRemoved).toBe(1);
      expect(result.gitStatsComputed).toBe(1);
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        'Reconciliation complete',
        expect.objectContaining({
          workspacesScanned: 2,
          workspacesChanged: 2,
          deltasEmitted: 4,
        })
      );
    });

    it('reports zero changes and deltas for repeated unchanged reconciliation', async () => {
      mockFindAllNonArchived.mockResolvedValue([
        createMockWorkspace({ id: 'ws-1', worktreePath: null }),
      ]);
      mockGetByWorkspaceId.mockReturnValue(createSnapshotEntry());
      mockUpsert
        .mockReturnValueOnce({ accepted: true, changed: true, emitted: true })
        .mockReturnValue({ accepted: true, changed: false, emitted: false });

      const initial = await service.reconcile();
      const unchanged = await service.reconcile();

      expect(initial).toMatchObject({
        workspacesScanned: 1,
        workspacesChanged: 1,
        deltasEmitted: 1,
      });
      expect(unchanged).toMatchObject({
        workspacesScanned: 1,
        workspacesChanged: 0,
        deltasEmitted: 0,
      });
      expect(mockLoggerInfo).toHaveBeenLastCalledWith(
        'Reconciliation complete',
        expect.objectContaining({
          workspacesScanned: 1,
          workspacesChanged: 0,
          deltasEmitted: 0,
        })
      );
    });
  });

  describe('lifecycle (start/stop)', () => {
    it('runs initial reconciliation immediately on start()', () => {
      mockFindAllNonArchived.mockResolvedValue([]);

      service.start();

      expect(mockFindAllNonArchived).toHaveBeenCalledTimes(1);
    });

    it('does not start a second reconciliation while one is still running', async () => {
      vi.useFakeTimers();

      // Make reconcile take a long time
      let resolveReconcile: () => void;
      const longPromise = new Promise<void>((resolve) => {
        resolveReconcile = resolve;
      });
      mockFindAllNonArchived.mockReturnValue(longPromise.then(() => []));

      service.start();

      // Advance well past the interval. Nothing else starts: the next delay is
      // only scheduled once the current run finishes, so overlap is impossible
      // rather than guarded against.
      vi.advanceTimersByTime(120_000);

      // findAllNonArchived should only have been called once (initial)
      expect(mockFindAllNonArchived).toHaveBeenCalledTimes(1);

      // Clean up
      resolveReconcile!();
      await service.stop();
      expect(mockFindAllNonArchived).toHaveBeenCalledTimes(1);

      vi.useRealTimers();
    });

    it('stop() cancels the pending delay and awaits in-progress reconciliation', async () => {
      let resolveReconcile: () => void;
      const longPromise = new Promise<void>((resolve) => {
        resolveReconcile = resolve;
      });
      mockFindAllNonArchived.mockReturnValue(longPromise.then(() => []));

      service.start();

      // Stop while reconciliation is in progress
      const stopPromise = service.stop();

      // Resolve the reconcile
      resolveReconcile!();

      // stop() should await the in-progress reconciliation
      await stopPromise;

      // Confirm it completed
      expect(mockFindAllNonArchived).toHaveBeenCalledTimes(1);
    });
  });
});

describe('per-graph snapshot reconciliation', () => {
  it('uses only the accessor, store, git, and session dependencies supplied at construction', async () => {
    const createDependencies = (workspaceId: string) => {
      const store = {
        getAllWorkspaceIds: vi.fn(() => []),
        canAcceptBranchObservation: () => true,
        canAcceptNameObservation: vi.fn(() => true),
        getByWorkspaceId: vi.fn(),
        remove: vi.fn(),
        restoreDoneSince: vi.fn(() => ({ accepted: false, changed: false, emitted: false })),
        upsert: vi.fn(() => ({ accepted: true, changed: true, emitted: true })),
      };
      return {
        createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
        gitOpsService: { getWorkspaceGitStats: vi.fn() },
        session: createMockBridges().session,
        workspaceMaintenanceService: {
          findActiveWithSessionsAndProject: vi
            .fn()
            .mockResolvedValue([createMockWorkspace({ id: workspaceId, worktreePath: null })]),
        },
        workspaceSnapshotStore: store,
      };
    };
    const firstDependencies = createDependencies('first');
    const secondDependencies = createDependencies('second');
    const first = new SnapshotReconciliationService(firstDependencies as never);
    new SnapshotReconciliationService(secondDependencies as never);

    await first.reconcile();

    expect(
      firstDependencies.workspaceMaintenanceService.findActiveWithSessionsAndProject
    ).toHaveBeenCalledOnce();
    expect(firstDependencies.workspaceSnapshotStore.upsert).toHaveBeenCalledWith(
      'first',
      expect.any(Object),
      'reconciliation',
      expect.any(Number)
    );
    expect(
      secondDependencies.workspaceMaintenanceService.findActiveWithSessionsAndProject
    ).not.toHaveBeenCalled();
    expect(secondDependencies.workspaceSnapshotStore.upsert).not.toHaveBeenCalled();
  });
});
