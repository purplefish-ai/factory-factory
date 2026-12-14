import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  WorkspaceGitHubBridge,
  WorkspacePRSnapshotBridge,
  WorkspaceQuerySessionBridge,
  WorkspaceSessionBridge,
} from '@/backend/services/workspace/service/bridges';
import { WorkspaceSnapshotStore } from '@/backend/services/workspace/service/snapshot/workspace-snapshot-store.service';
import { deriveWorkspaceFlowState } from '@/backend/services/workspace/service/state/flow-state';
import {
  CIStatus,
  KanbanColumn,
  PRState,
  RatchetState,
  RunScriptStatus,
  WorkspaceStatus,
  deriveWorkspaceSidebarStatus,
} from '@/shared/core';
import { createTestEventLog } from '@/test-utils/test-event-log';
import { workspaceQueryService } from './workspace-query.service';

const mockFindByProjectIdWithSessions = vi.fn();
const mockFindById = vi.fn();
const mockFindByIdWithProject = vi.fn();
const mockWorkspaceUpdate = vi.fn();
const mockResetPRDiscoveryBackoff = vi.fn();
const mockProjectFindById = vi.fn();
const mockDeriveWorkspaceRuntimeState = vi.fn();
const mockGetWorkspaceGitStats = vi.fn();
const mockGetCachedWorkspaceGitStats = vi.fn();

vi.mock('@/backend/services/workspace/resources/workspace.accessor', () => ({
  workspaceAccessor: {
    findByProjectIdWithSessions: (...args: unknown[]) => mockFindByProjectIdWithSessions(...args),
    findById: (...args: unknown[]) => mockFindById(...args),
    findByIdWithProject: (...args: unknown[]) => mockFindByIdWithProject(...args),
    update: (...args: unknown[]) => mockWorkspaceUpdate(...args),
  },
}));

vi.mock('@/backend/services/workspace/resources/workspace-pr.accessor', () => ({
  workspacePrAccessor: {
    resetDiscoveryBackoff: (...args: unknown[]) => mockResetPRDiscoveryBackoff(...args),
  },
}));

vi.mock('@/backend/services/workspace/resources/project.accessor', () => ({
  projectAccessor: {
    findById: (...args: unknown[]) => mockProjectFindById(...args),
  },
}));

vi.mock('@/backend/services/workspace/service/state/workspace-runtime-state', () => ({
  deriveWorkspaceRuntimeState: (...args: unknown[]) => mockDeriveWorkspaceRuntimeState(...args),
}));

vi.mock('@/backend/services/workspace/service/worktree/git-ops.service', () => ({
  gitOpsService: {
    getWorkspaceGitStats: (...args: unknown[]) => mockGetWorkspaceGitStats(...args),
    getCachedWorkspaceGitStats: (...args: unknown[]) => mockGetCachedWorkspaceGitStats(...args),
  },
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

function makeWorkspaceRow(id: string, worktreePath: string | null) {
  return {
    id,
    projectId: 'p1',
    name: id,
    status: WorkspaceStatus.READY,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    worktreePath,
    branchName: `feature/${id}`,
    prUrl: null,
    prs: [],
    prNumber: null,
    prState: 'NONE',
    prCiStatus: null,
    ratchetEnabled: false,
    ratchetState: 'IDLE',
    runScriptStatus: 'IDLE',
    hasHadSessions: true,
    agentSessions: [],
    terminalSessions: [],
  };
}

function defaultRuntimeState(workspace: { id: string }) {
  return {
    sessionIds: [workspace.id],
    isSessionWorking: false,
    isWorking: false,
    flowState: {
      hasActivePr: false,
      isWorking: false,
      shouldAnimateRatchetButton: false,
      phase: 'NO_PR',
      ciObservation: 'CHECKS_UNKNOWN',
    },
  };
}

describe('WorkspaceQueryService', () => {
  const mockGetAllPendingRequests = vi.fn<WorkspaceSessionBridge['getAllPendingRequests']>();
  const mockGetRuntimeSnapshot = vi.fn<WorkspaceQuerySessionBridge['getRuntimeSnapshot']>();
  const mockSessionBridge: WorkspaceQuerySessionBridge = {
    getAllPendingRequests: mockGetAllPendingRequests,
    getRuntimeSnapshot: mockGetRuntimeSnapshot,
  };

  const mockGithubCheckHealth = vi.fn();
  const mockGithubListReviewRequests = vi.fn();
  const mockGithubBridge: WorkspaceGitHubBridge = {
    checkHealth: mockGithubCheckHealth,
    listReviewRequests: mockGithubListReviewRequests,
  };

  const mockRefreshWorkspace = vi.fn();
  const mockPrSnapshotBridge: WorkspacePRSnapshotBridge = {
    refreshWorkspace: mockRefreshWorkspace,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCachedWorkspaceGitStats.mockReturnValue(null);
    mockGetWorkspaceGitStats.mockResolvedValue(null);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    workspaceQueryService.configure({
      session: mockSessionBridge,
      github: mockGithubBridge,
      prSnapshot: mockPrSnapshotBridge,
    });
  });
  it('counts empty boards as zero', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([]);
    mockGetAllPendingRequests.mockReturnValue(new Map());
    await expect(workspaceQueryService.boardCountsForProject('empty')).resolves.toEqual({
      working: 0,
      waiting: 0,
    });
  });

  it('returns the durable PR monitoring projection in collection results', async () => {
    const workspace = {
      ...makeWorkspaceRow('w-monitoring', null),
      prMonitoring: {
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 4,
        pauseReason: 'USER_STOPPED',
        pendingEventCount: 2,
      },
    };
    mockFindByProjectIdWithSessions.mockResolvedValue([workspace]);
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });
    mockDeriveWorkspaceRuntimeState.mockReturnValue(defaultRuntimeState(workspace));
    const counts = await workspaceQueryService.boardCountsForProject('p1');
    expect(mockGithubListReviewRequests).not.toHaveBeenCalled();
    expect(mockGetWorkspaceGitStats).not.toHaveBeenCalled();
    const result = await workspaceQueryService.listForProject('p1');
    expect(counts).toEqual({
      working: result.workspaces.filter((workspace) => workspace.kanbanColumn === 'WORKING').length,
      waiting: result.workspaces.filter((workspace) => workspace.kanbanColumn === 'WAITING').length,
    });
    expect(result.workspaces[0]).toMatchObject({
      prMonitoring: {
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 4,
        pauseReason: 'USER_STOPPED',
        pendingEventCount: 2,
      },
    });
  });

  it('listForProject applies runtime-derived reasons, newest first', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([
      { ...makeWorkspaceRow('w1', null), hasHadSessions: false },
      {
        ...makeWorkspaceRow('w2', '/tmp/w2'),
        prUrl: 'https://github.com/o/r/pull/2',
        prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/2' }],
        prState: 'OPEN',
        prCiStatus: 'PENDING',
        ratchetState: 'REVIEW_PENDING',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        agentSessions: [{ id: 'chat', name: null, workflow: null, model: null, status: 'IDLE' }],
      },
    ]);

    mockDeriveWorkspaceRuntimeState.mockImplementation((workspace: { id: string }) => ({
      sessionIds: [workspace.id],
      isSessionWorking: workspace.id === 'w2',
      isWorking: workspace.id === 'w2',
      flowState: {
        hasActivePr: workspace.id === 'w2',
        isWorking: false,
        shouldAnimateRatchetButton: workspace.id === 'w2',
        phase: workspace.id === 'w2' ? 'CI_WAIT' : 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    }));
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-01-02T00:00:00Z',
    });
    mockGetAllPendingRequests.mockReturnValue(
      new Map([
        [
          'chat',
          {
            requestId: 'ask',
            timestamp: '2026-01-02T00:00:00Z',
            toolName: 'AskUserQuestion',
            elicitation: 'form',
            input: { delivery: 'async', questions: [{ question: 'Which approach?' }] },
          },
        ],
      ])
    );

    const { workspaces: result } = await workspaceQueryService.listForProject('p1');

    expect(result).toHaveLength(2);
    await expect(workspaceQueryService.boardCountsForProject('p1')).resolves.toEqual({
      working: 0,
      waiting: 1,
    });
    expect((await workspaceQueryService.listForProject('p1')).workspaces).toEqual(result);
    expect(result[0]).toMatchObject({
      id: 'w2',
      isWorking: true,
      worktreePath: '/tmp/w2',
      kanbanColumn: 'WAITING',
      pendingRequestType: 'user_question',
      sessionSummaries: [
        { sessionId: 'chat', pendingTarget: { requestId: 'ask', delivery: 'async' } },
      ],
      ratchetButtonAnimated: true,
      flowPhase: 'CI_WAIT',
      statusReason: {
        code: 'NEEDS_ANSWER',
        label: 'Needs your answer',
      },
    });
    expect(result[1]).toMatchObject({
      id: 'w1',
      kanbanColumn: 'DONE',
      statusReason: {
        code: 'IDLE',
        label: 'No action needed',
      },
    });
  });

  it('keeps pending CI automation-owned without marking the session working', async () => {
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w-ci',
        name: 'Pending CI',
        status: WorkspaceStatus.READY,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        worktreePath: null,
        branchName: 'feature/pending-ci',
        prUrl: 'https://github.com/org/repo/pull/1',
        prs: [{ id: 'pr', url: 'https://github.com/org/repo/pull/1' }],
        prNumber: 1,
        prState: PRState.OPEN,
        prCiStatus: CIStatus.PENDING,
        prUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
        ratchetEnabled: true,
        ratchetState: RatchetState.CI_RUNNING,
        runScriptStatus: RunScriptStatus.IDLE,
        hasHadSessions: true,
        agentSessions: [],
        terminalSessions: [],
      },
    ]);
    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: [],
      isSessionWorking: false,
      isWorking: true,
      flowState: {
        hasActivePr: true,
        isWorking: true,
        shouldAnimateRatchetButton: true,
        phase: 'CI_WAIT',
        ciObservation: 'CHECKS_PENDING',
      },
    });
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });

    const result = await workspaceQueryService.listForProject('p1');

    expect(result.workspaces[0]).toMatchObject({
      id: 'w-ci',
      isWorking: false,
    });
  });

  it('derives a live WORKING column from session state, not the database row', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w1',
        status: WorkspaceStatus.READY,
        prUrl: null,
        prs: [],
        prState: PRState.NONE,
        prCiStatus: CIStatus.UNKNOWN,
        ratchetState: RatchetState.IDLE,
        runScriptStatus: RunScriptStatus.IDLE,
        hasHadSessions: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: ['s-1'],
      isSessionWorking: true,
      isWorking: true,
      flowState: {
        hasActivePr: false,
        isWorking: true,
        shouldAnimateRatchetButton: false,
        phase: 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    });
    mockGetAllPendingRequests.mockReturnValue(new Map());

    const { workspaces: result } = await workspaceQueryService.listForProject('proj-1');

    expect(result.map(({ id, kanbanColumn }) => ({ id, kanbanColumn }))).toEqual([
      { id: 'w1', kanbanColumn: KanbanColumn.WORKING },
    ]);
    expect(mockFindByProjectIdWithSessions).toHaveBeenCalledWith('proj-1', {
      excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
    });
  });

  it('treats an alive-but-idle session as working, matching the snapshot store', async () => {
    // Running between prompts must match the live board's WORKING state.
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w-alive',
        status: WorkspaceStatus.READY,
        prUrl: null,
        prs: [],
        prState: PRState.NONE,
        prCiStatus: CIStatus.UNKNOWN,
        ratchetState: RatchetState.IDLE,
        runScriptStatus: RunScriptStatus.IDLE,
        hasHadSessions: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        agentSessions: [
          { id: 's-alive', name: null, workflow: null, model: null, status: 'ACTIVE' },
        ],
      },
    ]);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'running',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    mockDeriveWorkspaceRuntimeState.mockImplementation(
      (
        workspace: { id: string },
        resolveSessionWorking: (ids: string[], id: string) => boolean
      ) => {
        const isSessionWorking = resolveSessionWorking(['s-alive'], workspace.id);
        return {
          sessionIds: ['s-alive'],
          isSessionWorking,
          isWorking: isSessionWorking,
          flowState: {
            hasActivePr: false,
            isWorking: false,
            shouldAnimateRatchetButton: false,
            phase: 'NO_PR',
            ciObservation: 'CHECKS_UNKNOWN',
          },
        };
      }
    );
    mockGetAllPendingRequests.mockReturnValue(new Map());

    const { workspaces: result } = await workspaceQueryService.listForProject('proj-1');

    expect(result[0]).toMatchObject({ id: 'w-alive', kanbanColumn: 'WORKING', isWorking: true });
  });

  it('derives a column only live session state produces', async () => {
    // SQL column filtering previously dropped this live WORKING workspace.
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w-live',
        status: WorkspaceStatus.READY,
        prUrl: null,
        prs: [],
        prState: PRState.NONE,
        prCiStatus: CIStatus.UNKNOWN,
        ratchetState: RatchetState.IDLE,
        runScriptStatus: RunScriptStatus.IDLE,
        hasHadSessions: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: ['s-1'],
      isSessionWorking: true,
      isWorking: true,
      flowState: {
        hasActivePr: false,
        isWorking: false,
        shouldAnimateRatchetButton: false,
        phase: 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    });
    mockGetAllPendingRequests.mockReturnValue(new Map());

    const { workspaces: result } = await workspaceQueryService.listForProject('proj-1');

    expect(result.map(({ id, kanbanColumn }) => ({ id, kanbanColumn }))).toEqual([
      { id: 'w-live', kanbanColumn: KanbanColumn.WORKING },
    ]);
    expect(mockFindByProjectIdWithSessions).toHaveBeenCalledWith('proj-1', {
      excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
    });
  });

  it('derives WAITING for FAILED workspaces', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w1',
        status: WorkspaceStatus.FAILED,
        prUrl: null,
        prs: [],
        prState: PRState.NONE,
        prCiStatus: CIStatus.UNKNOWN,
        ratchetState: RatchetState.IDLE,
        runScriptStatus: RunScriptStatus.IDLE,
        hasHadSessions: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: [],
      isSessionWorking: false,
      isWorking: false,
      flowState: {
        hasActivePr: false,
        isWorking: false,
        shouldAnimateRatchetButton: false,
        phase: 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    });
    mockGetAllPendingRequests.mockReturnValue(new Map());

    const { workspaces: result } = await workspaceQueryService.listForProject('proj-1');

    expect(result.map(({ id, kanbanColumn }) => ({ id, kanbanColumn }))).toEqual([
      { id: 'w1', kanbanColumn: KanbanColumn.WAITING },
    ]);
    expect(mockFindByProjectIdWithSessions).toHaveBeenCalledWith('proj-1', {
      excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
    });
  });

  it('surfaces session runtime errors in the initial workspace query', async () => {
    const erroredWorkspace = {
      id: 'w1',
      name: 'W1',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      worktreePath: null,
      branchName: null,
      prUrl: null,
      prs: [],
      prNumber: null,
      prState: PRState.NONE,
      prCiStatus: CIStatus.UNKNOWN,
      ratchetEnabled: false,
      ratchetState: RatchetState.IDLE,
      runScriptStatus: RunScriptStatus.IDLE,
      hasHadSessions: true,
      agentSessions: [
        {
          id: 's1',
          name: null,
          workflow: null,
          model: null,
          status: 'FAILED',
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ],
      terminalSessions: [],
    };

    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([erroredWorkspace]);
    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: ['s1'],
      isSessionWorking: false,
      isWorking: false,
      flowState: {
        hasActivePr: false,
        isWorking: false,
        shouldAnimateRatchetButton: false,
        phase: 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    });
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'error',
      processState: 'stopped',
      activity: 'IDLE',
      updatedAt: '2026-01-01T00:00:00.000Z',
      errorMessage: 'Session crashed',
    });
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });

    const { workspaces } = await workspaceQueryService.listForProject('p1');

    expect(workspaces[0]?.statusReason).toMatchObject({
      code: 'SESSION_ERROR',
      label: 'Retry after session error',
    });
  });

  it('listForProject serves git stats and caches review count', async () => {
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([
      {
        id: 'w1',
        name: 'W1',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        worktreePath: '/tmp/w1',
        branchName: 'feature/w1',
        prUrl: null,
        prs: [],
        prNumber: null,
        prState: 'NONE',
        prCiStatus: null,
        ratchetEnabled: false,
        ratchetState: 'IDLE',
        runScriptStatus: 'IDLE',
        hasHadSessions: true,
        agentSessions: [{ updatedAt: new Date('2026-01-03T00:00:00.000Z') }],
        terminalSessions: [],
      },
      {
        id: 'w2',
        name: 'W2',
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        worktreePath: null,
        branchName: null,
        prUrl: 'https://github.com/o/r/pull/2',
        prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/2' }],
        prNumber: 2,
        prState: 'OPEN',
        prCiStatus: 'PENDING',
        ratchetEnabled: true,
        ratchetState: 'REVIEW_PENDING',
        runScriptStatus: 'RUNNING',
        agentSessions: [],
        terminalSessions: [{ updatedAt: new Date('2026-01-04T00:00:00.000Z') }],
      },
    ]);

    mockDeriveWorkspaceRuntimeState.mockImplementation((workspace: { id: string }) => ({
      sessionIds: [workspace.id],
      isSessionWorking: workspace.id === 'w2',
      isWorking: workspace.id === 'w2',
      flowState: {
        hasActivePr: workspace.id === 'w2',
        isWorking: workspace.id === 'w2',
        shouldAnimateRatchetButton: workspace.id === 'w2',
        phase: workspace.id === 'w2' ? 'CI_WAIT' : 'NO_PR',
        ciObservation: 'CHECKS_UNKNOWN',
      },
    }));
    mockGetAllPendingRequests.mockReturnValue(new Map());

    mockGetCachedWorkspaceGitStats.mockImplementation((worktreePath: string) =>
      worktreePath === '/tmp/w1'
        ? { total: 3, additions: 2, deletions: 1, hasUncommitted: true }
        : null
    );

    mockGithubCheckHealth.mockResolvedValue({ isInstalled: true, isAuthenticated: true });
    mockGithubListReviewRequests.mockResolvedValue([
      { reviewDecision: 'APPROVED' },
      { reviewDecision: 'CHANGES_REQUESTED' },
    ]);

    const first = await workspaceQueryService.listForProject('p1');
    expect(first.reviewCount).toBe(0);
    expect(first.workspaces.map((workspace) => workspace.id)).toEqual(['w2', 'w1']);
    expect(first.workspaces[1]).toMatchObject({
      id: 'w1',
      isWorking: false,
      gitStats: expect.objectContaining({ total: 3 }),
      lastActivityAt: '2026-01-03T00:00:00.000Z',
    });
    expect(first.workspaces[0]).toMatchObject({
      id: 'w2',
      gitStats: null,
      lastActivityAt: '2026-01-04T00:00:00.000Z',
    });
    expect(mockGetCachedWorkspaceGitStats).toHaveBeenCalledWith('/tmp/w1', 'main');
    expect(mockGetWorkspaceGitStats).not.toHaveBeenCalled();

    await new Promise((resolve) => setImmediate(resolve));

    mockGithubListReviewRequests.mockClear();
    const second = await workspaceQueryService.listForProject('p1');
    expect(second.reviewCount).toBe(1);
    expect(mockGithubListReviewRequests).not.toHaveBeenCalled();
  });

  // Serve cached stats immediately; reconciliation streams the background warm.
  it('listForProject serves cached git stats without awaiting a recompute', async () => {
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([
      makeWorkspaceRow('cached', '/tmp/cached'),
      makeWorkspaceRow('uncached', '/tmp/uncached'),
      makeWorkspaceRow('no-worktree', null),
    ]);
    mockDeriveWorkspaceRuntimeState.mockImplementation(defaultRuntimeState);
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });

    mockGetCachedWorkspaceGitStats.mockImplementation((worktreePath: string) =>
      worktreePath === '/tmp/cached'
        ? { total: 3, additions: 2, deletions: 1, hasUncommitted: true }
        : null
    );

    let releaseRecompute: (() => void) | undefined;
    mockGetWorkspaceGitStats.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRecompute = () => resolve(null);
        })
    );

    const result = await workspaceQueryService.listForProject('p1');

    const byId = new Map(result.workspaces.map((w) => [w.id, w]));
    expect(byId.get('cached')?.gitStats).toEqual({
      total: 3,
      additions: 2,
      deletions: 1,
      hasUncommitted: true,
    });
    expect(byId.get('uncached')?.gitStats).toBeNull();
    expect(byId.get('no-worktree')?.gitStats).toBeNull();

    expect(mockGetWorkspaceGitStats).toHaveBeenCalledTimes(1);
    expect(mockGetWorkspaceGitStats).toHaveBeenCalledWith('/tmp/uncached', 'main');

    releaseRecompute?.();
  });

  it('listForProject does not stack duplicate background warms for the same worktree', async () => {
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([makeWorkspaceRow('w1', '/tmp/w1')]);
    mockDeriveWorkspaceRuntimeState.mockImplementation(defaultRuntimeState);
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });
    mockGetCachedWorkspaceGitStats.mockReturnValue(null);

    let releaseRecompute: (() => void) | undefined;
    mockGetWorkspaceGitStats.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRecompute = () => resolve(null);
        })
    );

    await workspaceQueryService.listForProject('p1');
    await workspaceQueryService.listForProject('p1');
    await workspaceQueryService.listForProject('p1');

    expect(mockGetWorkspaceGitStats).toHaveBeenCalledTimes(1);

    releaseRecompute?.();
  });

  it('returns derived fields equivalent to snapshot store for identical raw inputs', async () => {
    const workspace = {
      id: 'w-eq',
      projectId: 'p1',
      name: 'Equivalent Workspace',
      status: WorkspaceStatus.READY,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      worktreePath: null,
      branchName: 'feature/equivalence',
      prUrl: 'https://github.com/o/r/pull/12',
      prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/12' }],
      prNumber: 12,
      prState: PRState.OPEN,
      prCiStatus: CIStatus.PENDING,
      prUpdatedAt: new Date('2026-01-01T00:10:00.000Z'),
      ratchetEnabled: true,
      ratchetState: RatchetState.REVIEW_PENDING,
      prMonitoring: {
        enabled: true,
        recipientSessionId: 'main',
        bindingRevision: 1,
        pauseReason: null,
        pendingEventCount: 0,
      },
      prHasMergeConflict: false,
      runScriptStatus: RunScriptStatus.IDLE,
      hasHadSessions: true,
      githubIssueNumber: null,
      linearIssueId: null,
      agentSessions: [{ updatedAt: new Date('2026-01-01T00:20:00.000Z') }],
      terminalSessions: [],
    };

    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockFindByProjectIdWithSessions.mockResolvedValue([workspace]);
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });

    const flowState = deriveWorkspaceFlowState({
      prUrl: workspace.prUrl,
      prState: workspace.prState,
      prCiStatus: workspace.prCiStatus,
      prUpdatedAt: workspace.prUpdatedAt,
      ratchetEnabled: workspace.ratchetEnabled,
      ratchetState: workspace.ratchetState,
    });
    mockDeriveWorkspaceRuntimeState.mockReturnValue({
      sessionIds: ['s-eq'],
      isSessionWorking: false,
      isWorking: false,
      flowState,
    });

    const listed = await workspaceQueryService.listForProject('p1');
    const listedWorkspace = listed.workspaces[0];

    const snapshotStore = new WorkspaceSnapshotStore();
    snapshotStore.configure({
      deriveFlowState: (input) =>
        deriveWorkspaceFlowState({
          ...input,
          prUpdatedAt: input.prUpdatedAt ? new Date(input.prUpdatedAt) : null,
        }),
      deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    });
    snapshotStore.upsert(
      workspace.id,
      {
        projectId: workspace.projectId,
        name: workspace.name,
        status: workspace.status,
        createdAt: workspace.createdAt.toISOString(),
        branchName: workspace.branchName,
        prUrl: workspace.prUrl,
        prNumber: workspace.prNumber,
        prState: workspace.prState,
        prCiStatus: workspace.prCiStatus,
        prUpdatedAt: workspace.prUpdatedAt.toISOString(),
        ratchetEnabled: workspace.ratchetEnabled,
        ratchetState: workspace.ratchetState,
        hasMergeConflict: workspace.prHasMergeConflict,
        runScriptStatus: workspace.runScriptStatus,
        hasHadSessions: workspace.hasHadSessions,
        isWorking: false,
      },
      'test:equivalence',
      Date.now()
    );
    const snapshotEntry = snapshotStore.getByWorkspaceId(workspace.id);

    expect(snapshotEntry).toBeDefined();
    expect(listedWorkspace).toBeDefined();

    expect(listedWorkspace?.flowPhase).toBe(snapshotEntry?.flowPhase);
    expect(listedWorkspace?.ciObservation).toBe(snapshotEntry?.ciObservation);
    expect(listedWorkspace?.sidebarStatus).toEqual(snapshotEntry?.sidebarStatus);
    expect(listedWorkspace?.kanbanColumn).toBe(snapshotEntry?.kanbanColumn);
    expect(listedWorkspace?.statusReason).toEqual(snapshotEntry?.statusReason);
  });

  it('syncPRStatus and syncAllPRStatuses handle success and failure paths', async () => {
    mockFindById.mockResolvedValueOnce(null);
    await expect(workspaceQueryService.syncPRStatus('missing')).rejects.toThrow(
      'Workspace not found'
    );

    mockFindById.mockResolvedValueOnce({ id: 'w1', prUrl: null, prs: [] });
    await expect(workspaceQueryService.syncPRStatus('w1')).resolves.toEqual({
      success: false,
      reason: 'no_pr_url',
    });

    mockFindById.mockResolvedValueOnce({
      id: 'w1',
      prUrl: 'https://github.com/o/r/pull/1',
      prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/1' }],
    });
    mockFindById.mockResolvedValueOnce({ id: 'w1' });
    mockRefreshWorkspace.mockResolvedValueOnce({ success: false });
    await expect(workspaceQueryService.syncPRStatus('w1')).resolves.toEqual({
      success: false,
      reason: 'fetch_failed',
    });

    mockFindById.mockResolvedValueOnce({
      id: 'w1',
      prUrl: 'https://github.com/o/r/pull/1',
      prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/1' }],
    });
    mockFindById.mockResolvedValueOnce({ id: 'w1', prState: 'OPEN' });
    mockRefreshWorkspace.mockResolvedValueOnce({
      success: true,
      snapshot: { prNumber: 1, prState: 'OPEN' },
    });
    await expect(workspaceQueryService.syncPRStatus('w1')).resolves.toEqual({
      success: true,
      prState: 'OPEN',
    });

    mockFindByProjectIdWithSessions.mockResolvedValueOnce([
      { id: 'w1', prUrl: null, prs: [] },
      { id: 'w2', prUrl: null, prs: [] },
    ]);
    await expect(workspaceQueryService.syncAllPRStatuses('p1')).resolves.toEqual({
      queued: 0,
    });

    mockFindByProjectIdWithSessions.mockResolvedValueOnce([
      {
        id: 'w1',
        prUrl: 'https://github.com/o/r/pull/1',
        prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/1' }],
      },
      {
        id: 'w2',
        prUrl: 'https://github.com/o/r/pull/2',
        prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/2' }],
      },
    ]);
    mockRefreshWorkspace
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });

    await expect(workspaceQueryService.syncAllPRStatuses('p1')).resolves.toEqual({
      queued: 2,
    });
  });

  it('syncPRStatus resets discovery backoff before returning no_pr_url', async () => {
    mockFindById.mockResolvedValue({ id: 'w1', prUrl: null, prs: [] });
    mockResetPRDiscoveryBackoff.mockResolvedValue(true);

    await expect(workspaceQueryService.syncPRStatus('w1')).resolves.toEqual({
      success: false,
      reason: 'no_pr_url',
    });

    expect(mockResetPRDiscoveryBackoff).toHaveBeenCalledOnce();
    expect(mockResetPRDiscoveryBackoff).toHaveBeenCalledWith('w1');
    expect(mockRefreshWorkspace).not.toHaveBeenCalled();
  });

  it('syncAllPRStatuses does not reset discovery backoff for workspaces without PRs', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([
      { id: 'w1', prUrl: null, prs: [] },
      { id: 'w2', prUrl: null, prs: [] },
    ]);

    await expect(workspaceQueryService.syncAllPRStatuses('p1')).resolves.toEqual({ queued: 0 });

    expect(mockResetPRDiscoveryBackoff).not.toHaveBeenCalled();
  });

  it('skips concurrent syncAllPRStatuses calls while the workspace lookup is pending', async () => {
    const lookup =
      Promise.withResolvers<
        Array<{ id: string; prUrl: string | null; prs: Array<{ id: string; url: string }> }>
      >();
    const refreshStarted = Promise.withResolvers<void>();
    mockFindByProjectIdWithSessions.mockReturnValueOnce(lookup.promise);
    mockRefreshWorkspace.mockImplementationOnce(() => {
      refreshStarted.resolve();
      return Promise.resolve({ success: true });
    });

    const firstSync = workspaceQueryService.syncAllPRStatuses('p1');
    await Promise.resolve();

    await expect(workspaceQueryService.syncAllPRStatuses('p1')).resolves.toEqual({ queued: 0 });
    expect(mockFindByProjectIdWithSessions).toHaveBeenCalledTimes(1);

    lookup.resolve([
      {
        id: 'w1',
        prUrl: 'https://github.com/o/r/pull/1',
        prs: [{ id: 'pr', url: 'https://github.com/o/r/pull/1' }],
      },
    ]);
    await expect(firstSync).resolves.toEqual({ queued: 1 });
    await refreshStarted.promise;
    expect(mockRefreshWorkspace).toHaveBeenCalledTimes(1);
  });

  it('runs syncAllPRStatuses independently for different projects', async () => {
    let resolveFirstRefresh: ((result: { success: boolean }) => void) | undefined;
    const firstRefresh = new Promise<{ success: boolean }>((resolve) => {
      resolveFirstRefresh = resolve;
    });

    mockFindByProjectIdWithSessions.mockImplementation(async (projectId: string) => [
      {
        id: projectId === 'p1' ? 'w1' : 'w2',
        prs: [{ id: 'pr' }],
        prUrl: `https://github.com/o/r/pull/${projectId === 'p1' ? '1' : '2'}`,
      },
    ]);
    const refreshes = createTestEventLog<string>();
    mockRefreshWorkspace.mockImplementation((workspaceId: string) => {
      refreshes.record(workspaceId);
      return workspaceId === 'w1' ? firstRefresh : Promise.resolve({ success: true });
    });

    try {
      await expect(workspaceQueryService.syncAllPRStatuses('p1')).resolves.toEqual({ queued: 1 });
      await refreshes.waitForCount(1);
      expect(mockRefreshWorkspace).toHaveBeenCalledWith('w1', { force: false });

      await expect(workspaceQueryService.syncAllPRStatuses('p2')).resolves.toEqual({ queued: 1 });
      expect(mockFindByProjectIdWithSessions).toHaveBeenCalledWith('p2', {
        excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
      });
      await refreshes.waitForCount(2);
      expect(mockRefreshWorkspace).toHaveBeenCalledWith('w2', { force: false });
    } finally {
      resolveFirstRefresh?.({ success: true });
      await firstRefresh;
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

  it('queries active workspaces by excluding ARCHIVING and ARCHIVED statuses', async () => {
    mockFindByProjectIdWithSessions.mockResolvedValue([]);
    mockProjectFindById.mockResolvedValue({ id: 'p1', defaultBranch: 'main' });
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGithubCheckHealth.mockResolvedValue({ isInstalled: false, isAuthenticated: false });

    await workspaceQueryService.listForProject('p1');
    await workspaceQueryService.syncAllPRStatuses('p1');

    expect(mockFindByProjectIdWithSessions).toHaveBeenNthCalledWith(1, 'p1', {
      excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
    });
    expect(mockFindByProjectIdWithSessions).toHaveBeenNthCalledWith(2, 'p1', {
      excludeStatuses: [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED],
    });
  });
});
