import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubConnectivityError } from '@/backend/lib/github-cli-error';
import {
  createEventCollectorOrchestrator,
  type EventCollectorDependencies,
} from '@/backend/orchestration/snapshots/event-collector.orchestrator';
import { fireLifecycleNotification } from '@/backend/orchestration/workspace-lifecycle/workspace-children.orchestrator';
import {
  PR_SNAPSHOT_UPDATED,
  PR_URL_ATTACHED,
  prFetchCoordinator,
  prSnapshotService,
} from '@/backend/services/github';
import {
  workspaceDataService,
  workspacePRMonitoringService,
  workspacePrSnapshotService,
} from '@/backend/services/workspace';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { PRObservation } from '@/shared/pr-monitoring';
import { redObservation } from '@/shared/pr-monitoring.test-helpers';
import { createTestEventLog } from '@/test-utils/test-event-log';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { PrismaClient } from '@prisma-gen/client';
import type { PRObservationPorts } from './pr-observation-ports';
import { observePRWithOutcome } from './pr-observation.orchestrator';

const testDatabase = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    if (!testDatabase.prisma) {
      throw new Error('Integration database not initialized');
    }
    return testDatabase.prisma;
  },
}));

let db: IntegrationDatabase;
const fetchObservation = vi.fn<PRObservationPorts['fetchObservation']>();
const previousPrUrl = 'https://github.com/org/repo/pull/1';
const nextPrUrl = 'https://github.com/org/repo/pull/2';
function facts(url: string, overrides: Partial<PRObservation> = {}): PRObservation {
  return { ...redObservation, url, number: Number(url.split('/').at(-1)), ...overrides };
}
const ports: PRObservationPorts = {
  cacheScope: {},
  findPR: (target) => workspacePrSnapshotService.find(target),
  getMonitoring: (id) => workspacePRMonitoringService.get(id),
  fetchObservation,
  acceptObservation: (input) => workspacePrSnapshotService.acceptMonitoredObservation(input),
  publishAcceptedObservation: (event) => {
    prSnapshotService.emit(PR_SNAPSHOT_UPDATED, event);
  },
};

beforeAll(async () => {
  db = await createIntegrationDatabase();
  testDatabase.prisma = db.prisma;
  prSnapshotService.configure({
    observe: (target, options) => observePRWithOutcome(ports, target, options),
    workspace: {
      listPRs: (id) => workspacePrSnapshotService.list(id),
      findPR: (target) => workspacePrSnapshotService.find(target),
      attachPR: (id, url) => workspacePrSnapshotService.attach(id, url),
      attachToolDiscoveredPR: (id, dir, url) =>
        workspacePrSnapshotService.attachToolDiscoveredPR(id, dir, url),
      detachPR: (target) => workspacePrSnapshotService.detach(target),
      attachDiscoveredPRsIfClaimMatches: (id, claim, urls) =>
        workspacePrSnapshotService.attachDiscoveredPRsIfClaimMatches(id, claim, urls),
      findPRContext: (id) => workspaceDataService.findPRContext(id),
    },
  });
  await db.prisma.project.create({
    data: {
      id: 'pr-project',
      name: 'PR project',
      slug: 'pr-project',
      repoPath: '/tmp/pr-project',
      worktreeBasePath: '/tmp/pr-project-worktrees',
      githubOwner: 'org',
      githubRepo: 'repo',
    },
  });
}, 30_000);
beforeEach(() => {
  fetchObservation.mockReset();
});
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

it('picks up newly running CI with PR monitoring off after the real observation expires', async () => {
  const workspaceId = 'pr-ci-monitoring-off';
  await db.prisma.workspace.create({
    data: {
      id: workspaceId,
      name: workspaceId,
      projectId: 'pr-project',
      status: 'READY',
      branchName: 'workspace-branch',
      prMonitoring: { create: { enabled: false } },
    },
  });
  const clock = vi.spyOn(Date, 'now');
  const start = new Date('2026-12-09T17:55:18Z').getTime();
  clock.mockReturnValue(start);
  try {
    fetchObservation
      .mockResolvedValueOnce(facts(nextPrUrl, { ciStatus: 'SUCCESS', checks: [] }))
      .mockResolvedValueOnce(
        facts(nextPrUrl, {
          ciStatus: 'PENDING',
          checks: redObservation.checks.map((check) => ({
            ...check,
            status: 'IN_PROGRESS',
            conclusion: null,
            completedAt: null,
          })),
        })
      );
    const attached = await prSnapshotService.attachAndRefreshPR(workspaceId, nextPrUrl);
    expect(attached).toMatchObject({
      success: true,
      snapshot: { prCiStatus: 'SUCCESS' },
    });
    const { prId } = attached;
    if (!prId) {
      throw new Error('Missing attached PR ID');
    }
    clock.mockReturnValue(start + 25_000);
    expect(await prSnapshotService.refreshWorkspace(workspaceId, { force: false })).toMatchObject({
      success: true,
      snapshot: { prCiStatus: 'SUCCESS' },
    });
    expect(fetchObservation).toHaveBeenCalledOnce();

    clock.mockReturnValue(start + 92_000);
    expect(await prSnapshotService.refreshWorkspace(workspaceId, { force: false })).toMatchObject({
      success: true,
      snapshot: { prCiStatus: 'PENDING' },
    });
    expect(fetchObservation).toHaveBeenCalledTimes(2);
    expect(fetchObservation).toHaveBeenLastCalledWith(expect.anything(), undefined, {
      includeReviews: false,
    });
    // A scheduler candidate selected before this refresh committed can skip its GitHub read.
    const scheduledFetch = vi.fn(async () => true);
    await expect(
      prFetchCoordinator.coordinate({ workspaceId, prId }, scheduledFetch)
    ).resolves.toMatchObject({ status: 'skipped' });
    expect(scheduledFetch).not.toHaveBeenCalled();
    expect(await workspacePRMonitoringService.listPending(workspaceId)).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

describe('normalized PR attachment recovery', () => {
  it.each(['OPEN', 'MERGED', 'CLOSED'] as const)(
    'preserves a previous %s PR and isolates normalized observations for a newly attached URL',
    async (previousState) => {
      const workspaceId = `pr-${previousState}`;
      await db.prisma.workspace.create({
        data: {
          id: workspaceId,
          name: workspaceId,
          projectId: 'pr-project',
          status: 'READY',
          branchName: 'workspace-branch',
          prs: {
            create: {
              id: `old-${previousState}`,
              url: previousPrUrl,
              number: 1,
              state: previousState,
              reviewState: 'CHANGES_REQUESTED',
              ciStatus: 'FAILURE',
              hasMergeConflict: true,
            },
          },
          prMonitoring: { create: { enabled: true } },
        },
      });
      fetchObservation.mockRejectedValueOnce(new Error('GitHub unavailable'));
      const attached = await prSnapshotService.attachAndRefreshPR(workspaceId, nextPrUrl);
      expect(attached).toEqual({ success: false, reason: 'error', prId: expect.any(String) });
      const neutralCache = await db.prisma.workspacePR.findUniqueOrThrow({
        where: { workspaceId_url: { workspaceId, url: nextPrUrl } },
      });
      expect(neutralCache).toMatchObject({
        url: nextPrUrl,
        number: null,
        state: 'NONE',
        reviewState: null,
        ciStatus: 'UNKNOWN',
        hasMergeConflict: false,
        syncedAt: null,
        observation: null,
      });
      expect(await db.prisma.workspacePREvent.count({ where: { prId: neutralCache.id } })).toBe(0);

      // A late observation for the old association cannot overwrite its new sibling.
      fetchObservation.mockResolvedValueOnce(
        facts(previousPrUrl, {
          prState: 'MERGED',
          ciStatus: 'SUCCESS',
          reviewState: 'APPROVED',
          checks: [],
        })
      );
      expect(
        await prSnapshotService.refreshPR({ workspaceId, prId: `old-${previousState}` })
      ).toMatchObject({ success: true });
      expect(
        await db.prisma.workspacePR.findUniqueOrThrow({ where: { id: neutralCache.id } })
      ).toEqual(neutralCache);
      const previousAfterObservation = await db.prisma.workspacePR.findUniqueOrThrow({
        where: { id: `old-${previousState}` },
      });
      const next = facts(nextPrUrl, { ciStatus: 'PENDING', hasMergeConflict: true, checks: [] });
      fetchObservation.mockResolvedValueOnce(next);
      expect(
        await prSnapshotService.refreshPR({ workspaceId, prId: neutralCache.id })
      ).toMatchObject({ success: true });
      expect(
        await db.prisma.workspacePR.findUniqueOrThrow({ where: { id: neutralCache.id } })
      ).toMatchObject({
        url: nextPrUrl,
        state: 'OPEN',
        reviewState: null,
        ciStatus: 'PENDING',
        hasMergeConflict: true,
        revision: 1,
        observation: next,
      });
      expect(
        await db.prisma.workspacePR.findUniqueOrThrow({ where: { id: `old-${previousState}` } })
      ).toEqual(previousAfterObservation);
      expect(
        await workspacePRMonitoringService.listPending(workspaceId, neutralCache.id)
      ).toMatchObject([
        { kind: 'CONFLICT_DETECTED', payload: { target: { workspaceId, prId: neutralCache.id } } },
      ]);
      expect(
        await db.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })
      ).toMatchObject({ branchName: 'workspace-branch' });
    }
  );
});

it('keeps discovery tombstones and only explicit attachment reactivates and observes them', async () => {
  const workspaceId = 'tombstones';
  const checkedAt = new Date('2026-01-01T00:00:00Z');
  const nextCheckAt = new Date('2026-01-01T00:01:00Z');
  const claim = {
    githubOwner: 'org',
    githubRepo: 'repo',
    branchName: 'feature',
    checkedAt,
    nextCheckAt,
    retryCount: 1,
  };
  await db.prisma.workspace.create({
    data: {
      id: workspaceId,
      name: workspaceId,
      projectId: 'pr-project',
      status: 'READY',
      branchName: 'feature',
      prMonitoring: { create: { enabled: true } },
      prDiscovery: { create: { lastCheckedAt: checkedAt, nextCheckAt, retryCount: 1 } },
      prs: { create: { id: 'tombstone', url: previousPrUrl, detachedAt: checkedAt, revision: 4 } },
    },
  });
  const tombstone = await db.prisma.workspacePR.findUniqueOrThrow({ where: { id: 'tombstone' } });
  fetchObservation.mockResolvedValue(facts(nextPrUrl));
  const attachedEvents = vi.fn();
  prSnapshotService.on(PR_URL_ATTACHED, attachedEvents);
  try {
    expect(
      await prSnapshotService.attachDiscoveredPRsAndRefresh(
        workspaceId,
        [previousPrUrl, nextPrUrl, nextPrUrl],
        claim
      )
    ).toBe(1);
    const active = await workspacePrSnapshotService.list(workspaceId);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      url: nextPrUrl,
      state: 'OPEN',
      observation: facts(nextPrUrl),
    });
    expect(await db.prisma.workspacePR.findUniqueOrThrow({ where: { id: 'tombstone' } })).toEqual(
      tombstone
    );
    expect(fetchObservation).toHaveBeenCalledTimes(1);
    expect(attachedEvents).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      prId: active[0]!.id,
      prUrl: nextPrUrl,
    });
    expect(
      await prSnapshotService.attachDiscoveredPRsAndRefresh(
        workspaceId,
        [previousPrUrl, nextPrUrl],
        claim
      )
    ).toBe(0);
    expect(fetchObservation).toHaveBeenCalledTimes(1);
    expect(
      await workspacePRMonitoringService.listPending(workspaceId, active[0]!.id)
    ).toMatchObject([{ kind: 'CI_FAILED' }]);
    fetchObservation.mockResolvedValueOnce(facts(previousPrUrl));
    expect(await prSnapshotService.attachAndRefreshPR(workspaceId, previousPrUrl)).toMatchObject({
      success: true,
      prId: 'tombstone',
    });
    expect(await workspacePrSnapshotService.find({ workspaceId, prId: 'tombstone' })).toMatchObject(
      { detachedAt: null, state: 'OPEN', observation: facts(previousPrUrl) }
    );
    expect(await workspacePrSnapshotService.list(workspaceId)).toHaveLength(2);
  } finally {
    prSnapshotService.off(PR_URL_ATTACHED, attachedEvents);
  }
});

describe('tool-discovered PR attachments', () => {
  const workspaceId = 'tool-discovery';
  const workingDir = '/tmp/pr-project-worktrees/tool-discovery';
  const checkedAt = new Date('2026-01-01T00:00:00Z');
  const claim = {
    githubOwner: 'org',
    githubRepo: 'repo',
    branchName: 'feature',
    checkedAt,
    nextCheckAt: new Date('2026-01-01T00:01:00Z'),
    retryCount: 1,
  };
  const attachedEvents = vi.fn();

  function attachFromTool() {
    return prSnapshotService.attachToolDiscoveredPRAndRefresh(workspaceId, workingDir, nextPrUrl);
  }

  function associations() {
    return db.prisma.workspacePR.findMany({ where: { workspaceId } });
  }

  beforeEach(async () => {
    await db.prisma.workspace.create({
      data: {
        id: workspaceId,
        name: workspaceId,
        projectId: 'pr-project',
        status: 'READY',
        branchName: claim.branchName,
        worktreePath: workingDir,
        prMonitoring: { create: { enabled: true } },
        prDiscovery: {
          create: { lastCheckedAt: checkedAt, nextCheckAt: claim.nextCheckAt, retryCount: 1 },
        },
      },
    });
    fetchObservation.mockResolvedValue(facts(nextPrUrl));
    attachedEvents.mockClear();
    prSnapshotService.on(PR_URL_ATTACHED, attachedEvents);
  });

  afterEach(async () => {
    prSnapshotService.off(PR_URL_ATTACHED, attachedEvents);
    await db.prisma.workspace.deleteMany({ where: { id: workspaceId } });
  });

  it('publishes and refreshes a single association across concurrent tool discoveries', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, attachFromTool));
    const rows = await associations();
    expect(rows).toMatchObject([{ url: nextPrUrl, state: 'OPEN', number: 2 }]);
    expect(results.filter((result) => result.outcome === 'attached')).toEqual([
      { outcome: 'attached', prId: rows[0]!.id, syncStatus: 'synced' },
    ]);
    expect(results.filter((result) => result.outcome !== 'attached')).toEqual(
      Array(7).fill({
        outcome: 'already_linked',
        prId: rows[0]!.id,
        syncStatus: expect.stringMatching(/^(pending|synced)$/),
      })
    );
    expect(attachedEvents).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      prId: rows[0]!.id,
      prUrl: nextPrUrl,
    });
    expect(fetchObservation).toHaveBeenCalledTimes(1);
  });

  it('publishes one attachment when the tool discovery races a direct attachment', async () => {
    const refresh = vi.spyOn(prSnapshotService, 'refreshPR');
    try {
      const [direct, fallback] = await Promise.all([
        prSnapshotService.attachAndRefreshPR(workspaceId, nextPrUrl),
        attachFromTool(),
      ]);
      const rows = await associations();
      expect(rows).toMatchObject([{ url: nextPrUrl, state: 'OPEN' }]);
      expect(direct).toMatchObject({ success: true, prId: rows[0]!.id });
      expect(fallback).toMatchObject({
        outcome: expect.stringMatching(/^(attached|already_linked)$/),
        prId: rows[0]!.id,
      });
      expect(attachedEvents).toHaveBeenCalledExactlyOnceWith({
        workspaceId,
        prId: rows[0]!.id,
        prUrl: nextPrUrl,
      });
      expect(refresh).toHaveBeenCalledTimes(fallback.outcome === 'attached' ? 2 : 1);
    } finally {
      refresh.mockRestore();
    }
  });

  it('publishes one attachment when the tool discovery races a claimed scheduler discovery', async () => {
    const [scheduled, fallback] = await Promise.all([
      prSnapshotService.attachDiscoveredPRsAndRefresh(workspaceId, [nextPrUrl], claim),
      attachFromTool(),
    ]);
    const rows = await associations();
    expect(rows).toMatchObject([{ url: nextPrUrl, state: 'OPEN' }]);
    expect(scheduled + Number(fallback.outcome === 'attached')).toBe(1);
    expect(fallback).toMatchObject({
      outcome: scheduled === 0 ? 'attached' : 'already_linked',
      prId: rows[0]!.id,
    });
    expect(attachedEvents).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      prId: rows[0]!.id,
      prUrl: nextPrUrl,
    });
    expect(fetchObservation).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'leaves an equivalent association untouched (detached=%s)',
    async (detached) => {
      const existing = await db.prisma.workspacePR.create({
        data: {
          workspaceId,
          url: 'https://github.com/ORG/Repo/pull/2',
          detachedAt: detached ? checkedAt : null,
          revision: 4,
        },
      });
      expect(await attachFromTool()).toEqual(
        detached
          ? { outcome: 'detached', prId: existing.id }
          : { outcome: 'already_linked', prId: existing.id, syncStatus: 'pending' }
      );
      expect(await associations()).toEqual([existing]);
      expect(attachedEvents).not.toHaveBeenCalled();
      expect(fetchObservation).not.toHaveBeenCalled();
    }
  );

  it.each(['ARCHIVING', 'ARCHIVED', 'moved', 'deleted'] as const)(
    'checks workspace eligibility at the write (%s)',
    async (change) => {
      if (change === 'deleted') {
        await db.prisma.workspace.delete({ where: { id: workspaceId } });
      } else {
        await db.prisma.workspace.update({
          where: { id: workspaceId },
          data:
            change === 'moved' ? { worktreePath: '/tmp/different-worktree' } : { status: change },
        });
      }
      expect(await attachFromTool()).toEqual({ outcome: 'workspace_unavailable' });
      expect(await associations()).toEqual([]);
      expect(attachedEvents).not.toHaveBeenCalled();
      expect(fetchObservation).not.toHaveBeenCalled();
    }
  );

  it('accepts the same worktree after an archive rolls back', async () => {
    const where = { id: workspaceId };
    await db.prisma.workspace.update({ where, data: { status: 'ARCHIVING' } });
    await db.prisma.workspace.update({ where, data: { status: 'READY' } });
    expect(await attachFromTool()).toMatchObject({ outcome: 'attached', syncStatus: 'synced' });
    expect(await associations()).toMatchObject([{ url: nextPrUrl }]);
  });

  it('leaves the new row unsynced after an initial GitHub failure and skips duplicate refreshes', async () => {
    fetchObservation.mockRejectedValueOnce(
      new GitHubConnectivityError('GitHub is unavailable', new Error('connection failed'))
    );
    const attached = await attachFromTool();
    const rows = await associations();
    expect(rows).toMatchObject([{ url: nextPrUrl, state: 'NONE', syncedAt: null }]);
    expect(attached).toEqual({ outcome: 'attached', prId: rows[0]!.id, syncStatus: 'pending' });
    expect(await attachFromTool()).toEqual({
      outcome: 'already_linked',
      prId: rows[0]!.id,
      syncStatus: 'pending',
    });
    expect(attachedEvents).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      prId: rows[0]!.id,
      prUrl: nextPrUrl,
    });
    expect(fetchObservation).toHaveBeenCalledTimes(1);
  });
});

it('persists one parent notification per accepted NONE-to-OPEN association and none for stale writes', async () => {
  await db.prisma.workspace.create({
    data: { id: 'parent', name: 'Parent', projectId: 'pr-project', status: 'READY' },
  });
  const workspaceId = 'child';
  await db.prisma.workspace.create({
    data: {
      id: workspaceId,
      name: 'Child',
      projectId: 'pr-project',
      status: 'READY',
      parentWorkspaceId: 'parent',
      prMonitoring: { create: { enabled: true } },
    },
  });
  const notificationWrites = createTestEventLog<ReturnType<typeof fireLifecycleNotification>>();
  const notifyParent = vi.fn((...args: Parameters<typeof fireLifecycleNotification>) => {
    const persistence = fireLifecycleNotification(...args);
    notificationWrites.record(persistence);
    return persistence;
  });
  const collector = createEventCollectorOrchestrator(
    unsafeCoerce<EventCollectorDependencies>({
      createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
      fireLifecycleNotification: notifyParent,
      prSnapshotService,
      workspaceActivityService: new EventEmitter(),
      workspaceStateMachine: new EventEmitter(),
      ratchetService: Object.assign(new EventEmitter(), {
        wakePendingEvents: vi.fn().mockResolvedValue(undefined),
      }),
      runScriptStateMachine: new EventEmitter(),
      sessionDomainService: new EventEmitter(),
      workspaceDataService: {
        subscribeAcceptedBranch: () => vi.fn(),
        findRatchetProjection: vi.fn().mockResolvedValue(null),
      },
      workspaceSnapshotStore: { getAllWorkspaceIds: () => [], upsert: vi.fn() },
    })
  );
  collector.start();
  try {
    fetchObservation.mockResolvedValueOnce(facts(previousPrUrl));
    const first = await prSnapshotService.attachAndRefreshPR(workspaceId, previousPrUrl);
    expect(first.success).toBe(true);
    await notificationWrites.waitForCount(1);
    await notificationWrites.events[0];
    expect(await db.prisma.workspaceNotification.count({ where: { workspaceId: 'parent' } })).toBe(
      1
    );
    const firstPR = await db.prisma.workspacePR.findUniqueOrThrow({
      where: { workspaceId_url: { workspaceId, url: previousPrUrl } },
    });
    fetchObservation.mockResolvedValueOnce(facts(previousPrUrl));
    await prSnapshotService.refreshPR({ workspaceId, prId: firstPR.id });
    fetchObservation.mockResolvedValueOnce(facts(nextPrUrl));
    expect((await prSnapshotService.attachAndRefreshPR(workspaceId, nextPrUrl)).success).toBe(true);
    await notificationWrites.waitForCount(2);
    await notificationWrites.events[1];
    expect(await db.prisma.workspaceNotification.count({ where: { workspaceId: 'parent' } })).toBe(
      2
    );
    const thirdUrl = 'https://github.com/org/repo/pull/3';
    const third = await workspacePrSnapshotService.attach(workspaceId, thirdUrl);
    fetchObservation.mockImplementationOnce(async () => {
      await db.prisma.workspacePRMonitoring.update({
        where: { workspaceId },
        data: { eventEpoch: { increment: 1 } },
      });
      return facts(thirdUrl);
    });
    expect(await prSnapshotService.refreshPR({ workspaceId, prId: third.prId })).toEqual({
      success: false,
      reason: 'stale_observation',
    });
    expect(await workspacePrSnapshotService.find({ workspaceId, prId: third.prId })).toMatchObject({
      state: 'NONE',
      observation: null,
    });
    expect(notifyParent).toHaveBeenCalledTimes(2);
    await Promise.all(notifyParent.mock.results.map((result) => result.value));
    const notifications = await db.prisma.workspaceNotification.findMany({
      where: { workspaceId: 'parent' },
    });
    expect(notifications).toHaveLength(2);
    for (const notification of notifications) {
      expect(notification).toMatchObject({
        sourceWorkspaceId: workspaceId,
        message: 'A pull request has been opened.',
      });
    }
  } finally {
    collector.stop();
  }
});

describe('automatic PR refresh throttling', () => {
  it('observes a merge once, then skips the merged PR until an explicit refresh', async () => {
    const workspaceId = 'pr-automatic-refresh';
    const prUrl = 'https://github.com/org/repo/pull/7';
    await db.prisma.workspace.create({
      data: {
        id: workspaceId,
        name: workspaceId,
        projectId: 'pr-project',
        status: 'READY',
        branchName: 'automatic-refresh',
        prMonitoring: { create: { enabled: true } },
      },
    });
    fetchObservation.mockResolvedValueOnce(facts(prUrl));
    expect(await prSnapshotService.attachAndRefreshPR(workspaceId, prUrl)).toMatchObject({
      success: true,
      snapshot: { prState: 'OPEN' },
    });
    expect(fetchObservation).toHaveBeenCalledTimes(1);

    // An automatic refresh right after an accepted observation reuses it.
    expect(await prSnapshotService.refreshWorkspace(workspaceId, { force: false })).toMatchObject({
      success: true,
      snapshot: { prState: 'OPEN' },
    });
    expect(fetchObservation).toHaveBeenCalledTimes(1);

    const realNow = Date.now();
    const now = vi.spyOn(Date, 'now');
    try {
      // GitHub reports the merge before the app has committed it: the automatic
      // idle/page-load path must still observe it once.
      now.mockReturnValue(realNow + 2 * 60_000);
      fetchObservation.mockResolvedValue(facts(prUrl, { prState: 'MERGED', checks: [] }));
      expect(await prSnapshotService.refreshWorkspace(workspaceId, { force: false })).toMatchObject(
        { success: true, snapshot: { prState: 'MERGED' } }
      );
      expect(fetchObservation).toHaveBeenCalledTimes(2);

      // Past every cooldown, the committed merge keeps automatic refreshes off GitHub.
      now.mockReturnValue(realNow + 10 * 60_000);
      expect(await prSnapshotService.refreshWorkspace(workspaceId, { force: false })).toMatchObject(
        { success: true, snapshot: { prState: 'MERGED' } }
      );
      expect(fetchObservation).toHaveBeenCalledTimes(2);

      await prSnapshotService.refreshWorkspace(workspaceId, { force: true });
      expect(fetchObservation).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
    }
  });
});
