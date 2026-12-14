import { beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceQueryService } from './workspace-query.service';

const { findWorkspaces, getCachedStats, getStats } = vi.hoisted(() => ({
  findWorkspaces: vi.fn(),
  getCachedStats: vi.fn(),
  getStats: vi.fn(),
}));

vi.mock('@/backend/services/workspace/resources/workspace.accessor', () => ({
  workspaceAccessor: { findByProjectIdWithSessions: findWorkspaces },
}));
vi.mock('@/backend/services/workspace/resources/project.accessor', () => ({
  projectAccessor: { findById: vi.fn().mockResolvedValue({ defaultBranch: 'trunk' }) },
}));
vi.mock('@/backend/services/workspace/service/worktree/git-ops.service', () => ({
  gitOpsService: { getCachedWorkspaceGitStats: getCachedStats, getWorkspaceGitStats: getStats },
}));

function row(id: string) {
  return {
    id,
    projectId: 'p1',
    name: id,
    status: 'READY',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    worktreePath: `/tmp/${id}`,
    prUrl: null,
    prState: 'NONE',
    prCiStatus: 'UNKNOWN',
    prs: [],
    ratchetEnabled: false,
    ratchetState: 'IDLE',
    runScriptStatus: 'IDLE',
    hasHadSessions: true,
    agentSessions: [],
    terminalSessions: [],
  };
}

const stats: Record<string, unknown> = {
  '/tmp/edited': { total: 1, additions: 4, deletions: 0, hasUncommitted: true },
  '/tmp/committed': { total: 2, additions: 9, deletions: 3, hasUncommitted: false },
  '/tmp/clean': { total: 0, additions: 0, deletions: 0, hasUncommitted: false },
};

describe('workspace collection placement of unmerged changes', () => {
  beforeEach(() => {
    findWorkspaces.mockResolvedValue(['edited', 'committed', 'clean', 'unknown'].map(row));
    getCachedStats.mockImplementation((worktreePath: string) => stats[worktreePath] ?? null);
    getStats.mockResolvedValue(null);
    workspaceQueryService.configure({
      session: {
        getAllPendingRequests: () => new Map(),
        getRuntimeSnapshot: () => ({
          phase: 'idle',
          processState: 'alive',
          activity: 'IDLE',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      },
      github: {
        checkHealth: vi.fn().mockResolvedValue({ isInstalled: false, isAuthenticated: false }),
        listReviewRequests: vi.fn().mockResolvedValue([]),
      },
      prSnapshot: { refreshWorkspace: vi.fn().mockResolvedValue(undefined) },
    });
  });

  it('places finished work without a PR from cached git stats in lists and counts', async () => {
    const counts = await workspaceQueryService.boardCountsForProject('p1');
    // Counts never warm Git; only the list does, and only for misses.
    expect(getStats).not.toHaveBeenCalled();
    const { workspaces } = await workspaceQueryService.listForProject('p1');
    const byId = new Map(workspaces.map((w) => [w.id, w]));

    expect(byId.get('edited')).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'UNMERGED_CHANGES', label: 'Review uncommitted changes' },
    });
    expect(byId.get('committed')).toMatchObject({
      kanbanColumn: 'WAITING',
      statusReason: { code: 'UNMERGED_CHANGES', label: 'Review changes without a PR' },
    });
    // No changes, or none known yet, keep the existing Done placement.
    expect(byId.get('clean')).toMatchObject({ kanbanColumn: 'DONE' });
    expect(byId.get('unknown')).toMatchObject({ kanbanColumn: 'DONE', gitStats: null });
    expect(counts).toEqual({ working: 0, waiting: 2 });
    expect(getCachedStats).toHaveBeenCalledWith('/tmp/edited', 'trunk');
    expect(getStats).toHaveBeenCalledExactlyOnceWith('/tmp/unknown', 'trunk');
  });
});
