import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVICE_LIMITS } from '@/backend/services/constants';
import {
  createEventCollectorOrchestrator,
  type EventCollectorDependencies,
} from './event-collector.orchestrator';

vi.mock('@/backend/services/github', () => ({
  PR_SNAPSHOT_UPDATED: 'pr_snapshot_updated',
  PR_URL_ATTACHED: 'pr_url_attached',
  PR_DETACHED: 'pr_detached',
}));
vi.mock('@/backend/orchestration/pull-requests/ratchet.service', () => ({
  RATCHET_DISPATCH_CHANGED: 'ratchet_dispatch_changed',
  RATCHET_STATE_CHANGED: 'ratchet_state_changed',
  RATCHET_TOGGLED: 'ratchet_toggled',
}));
vi.mock('@/backend/services/run-script', () => ({
  RUN_SCRIPT_STATUS_CHANGED: 'run_script_status_changed',
}));
vi.mock('@/backend/services/workspace', () => ({
  WORKSPACE_CREATED: 'workspace_created',
  WORKSPACE_STATE_CHANGED: 'workspace_state_changed',
}));

function createCollector() {
  const activity = new EventEmitter();
  const refresh = vi.fn().mockResolvedValue({ success: true });
  // Only event subscriptions and idle refreshes are exercised by this fixture.
  const dependencies = {
    createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
    prSnapshotService: Object.assign(new EventEmitter(), { refreshWorkspace: refresh }),
    workspaceActivityService: activity,
    workspaceStateMachine: new EventEmitter(),
    ratchetService: new EventEmitter(),
    runScriptStateMachine: new EventEmitter(),
    sessionDomainService: new EventEmitter(),
    workspaceDataService: { subscribeAcceptedBranch: () => vi.fn() },
    workspaceSnapshotStore: {
      getAllWorkspaceIds: () => [],
      getByWorkspaceId: () => ({ projectId: 'project-1' }),
      upsert: vi.fn(),
    },
  } as unknown as EventCollectorDependencies;
  return { collector: createEventCollectorOrchestrator(dependencies), activity, refresh };
}

describe('idle PR refresh cooldown under capacity pressure', () => {
  afterEach(() => vi.useRealTimers());
  it('allows the first idle refresh at time zero and suppresses its immediate repeat', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { collector, activity, refresh } = createCollector();
    collector.start();
    activity.emit('workspace_idle', { workspaceId: 'ws-1' });
    activity.emit('workspace_idle', { workspaceId: 'ws-1' });
    expect(refresh).toHaveBeenCalledExactlyOnceWith('ws-1', { force: false });
    collector.stop();
  });

  it('preserves live idle cooldowns at capacity and admits new work after expiry', () => {
    vi.useFakeTimers();
    const { collector, activity, refresh } = createCollector();
    collector.start();
    const handler = (event: { workspaceId: string }) => activity.emit('workspace_idle', event);
    const capacity = SERVICE_LIMITS.workspaceScopedCacheMaxEntries;
    vi.setSystemTime(100_000);
    for (let index = 0; index < capacity; index++) {
      handler({ workspaceId: `ws-${index}` });
    }
    expect(refresh).toHaveBeenCalledTimes(capacity);

    vi.setSystemTime(130_000);
    handler({ workspaceId: 'ws-0' });
    handler({ workspaceId: 'overflow' });
    handler({ workspaceId: 'ws-0' });
    expect(refresh).toHaveBeenCalledTimes(capacity + 2);

    // Refill all expired slots. No live entry may be evicted by another idle.
    for (let index = 0; index < capacity; index++) {
      handler({ workspaceId: `burst-${index}` });
    }
    const callsAtCapacity = refresh.mock.calls.length;
    handler({ workspaceId: 'overflow-again' });
    handler({ workspaceId: 'ws-0' });
    expect(refresh).toHaveBeenCalledTimes(callsAtCapacity);
    vi.setSystemTime(160_000);
    handler({ workspaceId: 'overflow-again' });
    expect(refresh).toHaveBeenCalledTimes(callsAtCapacity + 1);
    expect(refresh).toHaveBeenLastCalledWith('overflow-again', { force: false });
    collector.stop();
  });
});

describe('idle Git stats refresh', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const stats = { total: 2, additions: 3, deletions: 1, hasUncommitted: true };

  function createGitCollector(options: {
    worktreePath?: string | null;
    gitStats?: typeof stats | null;
    tracked?: boolean;
  }) {
    const activity = new EventEmitter();
    const upsert = vi.fn();
    const findWorktreeContext = vi.fn().mockResolvedValue({
      id: 'ws-1',
      worktreePath: options.worktreePath === undefined ? '/tmp/ws-1' : options.worktreePath,
      project: { defaultBranch: 'trunk' },
    });
    const refreshWorkspaceGitStats = vi.fn().mockResolvedValue(options.gitStats ?? null);
    const dependencies = {
      createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
      prSnapshotService: Object.assign(new EventEmitter(), {
        refreshWorkspace: vi.fn().mockResolvedValue({ success: true }),
      }),
      gitOpsService: { refreshWorkspaceGitStats },
      workspaceActivityService: activity,
      workspaceStateMachine: new EventEmitter(),
      ratchetService: new EventEmitter(),
      runScriptStateMachine: new EventEmitter(),
      sessionDomainService: new EventEmitter(),
      workspaceDataService: { subscribeAcceptedBranch: () => vi.fn(), findWorktreeContext },
      workspaceSnapshotStore: {
        getAllWorkspaceIds: () => [],
        getByWorkspaceId: () => (options.tracked === false ? undefined : { projectId: 'p' }),
        upsert,
      },
    } as unknown as EventCollectorDependencies;
    const collector = createEventCollectorOrchestrator(dependencies);
    const gitUpserts = () => upsert.mock.calls.filter(([, fields]) => 'gitStats' in fields);
    return { collector, activity, refreshWorkspaceGitStats, gitUpserts };
  }

  async function settle() {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  }

  it('publishes the worktree stats when a turn ends, timestamped before the read', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5000);
    const { collector, activity, refreshWorkspaceGitStats, gitUpserts } = createGitCollector({
      gitStats: stats,
    });
    collector.start();
    activity.emit('workspace_idle', { workspaceId: 'ws-1' });
    vi.setSystemTime(9000);
    await settle();
    expect(refreshWorkspaceGitStats).toHaveBeenCalledExactlyOnceWith('/tmp/ws-1', 'trunk');
    expect(gitUpserts()).toEqual([['ws-1', { gitStats: stats }, 'event:workspace_idle', 5000]]);
    collector.stop();
  });

  it.each([
    ['no worktree', { worktreePath: null, gitStats: stats }],
    ['no stats', { gitStats: null }],
    ['an untracked workspace', { gitStats: stats, tracked: false }],
  ] as const)('publishes nothing for %s', async (_name, options) => {
    const { collector, activity, gitUpserts } = createGitCollector(options);
    collector.start();
    activity.emit('workspace_idle', { workspaceId: 'ws-1' });
    await settle();
    expect(gitUpserts()).toEqual([]);
    collector.stop();
  });

  it('drops a read that finishes after the collector stops', async () => {
    const { collector, activity, gitUpserts } = createGitCollector({ gitStats: stats });
    collector.start();
    activity.emit('workspace_idle', { workspaceId: 'ws-1' });
    collector.stop();
    await settle();
    expect(gitUpserts()).toEqual([]);
  });
});
