import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { prDetectionInterceptor } from '@/backend/interceptors/pr-detection.interceptor';
import { GitHubConnectivityError } from '@/backend/lib/github-cli-error';
import { PR_SNAPSHOT_UPDATED, PR_URL_ATTACHED, prSnapshotService } from '@/backend/services/github';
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
import { deferred } from '@/test-utils/deferred';
import type { PrismaClient } from '@prisma-gen/client';
import type { PRObservationPorts } from './pr-observation-ports';
import { observePRWithOutcome } from './pr-observation.orchestrator';

const database = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    if (!database.prisma) {
      throw new Error('Missing test database');
    }
    return database.prisma;
  },
}));
let db: IntegrationDatabase;
const fetchObservation = vi.fn<PRObservationPorts['fetchObservation']>();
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
  database.prisma = db.prisma;
  await db.prisma.project.create({
    data: {
      id: 'multi-project',
      name: 'Project',
      slug: 'multi-project',
      repoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
    },
  });
  await db.prisma.workspace.create({
    data: {
      id: 'multi',
      projectId: 'multi-project',
      name: 'Multi',
      branchName: 'workspace-branch',
      worktreePath: '/tmp/worktrees/multi',
      status: 'READY',
      prMonitoring: { create: {} },
      prDiscovery: { create: {} },
      prs: {
        create: { id: 'pr-a', url: 'https://github.com/org/repo/pull/1', number: 1, state: 'OPEN' },
      },
    },
  });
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
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

it('adds another PR without replacing its sibling or changing the workspace branch', async () => {
  fetchObservation.mockResolvedValue({
    ...redObservation,
    url: 'https://github.com/org/repo/pull/2',
    number: 2,
    ciStatus: 'PENDING',
    headBranch: 'other-branch',
    checks: [],
  });
  await prSnapshotService.attachAndRefreshPR('multi', 'https://github.com/org/repo/pull/2');
  expect(
    await db.prisma.workspacePR.count({ where: { workspaceId: 'multi', detachedAt: null } })
  ).toBe(2);
  expect(await db.prisma.workspacePR.findUnique({ where: { id: 'pr-a' } })).toMatchObject({
    url: 'https://github.com/org/repo/pull/1',
  });
  expect(await db.prisma.workspace.findUnique({ where: { id: 'multi' } })).toMatchObject({
    branchName: 'workspace-branch',
  });
});

it('rejects a refresh started before detach and reattach', async () => {
  const attached = await workspacePrSnapshotService.attach(
    'multi',
    'https://github.com/other/repo/pull/8'
  );
  const refreshStarted = deferred();
  const observation = deferred<PRObservation>();
  fetchObservation.mockImplementationOnce(() => {
    refreshStarted.resolve();
    return observation.promise;
  });
  const refresh = prSnapshotService.refreshPR({ workspaceId: 'multi', prId: attached.prId });
  await refreshStarted.promise;
  await workspacePrSnapshotService.detach({ workspaceId: 'multi', prId: attached.prId });
  await workspacePrSnapshotService.attach('multi', 'https://github.com/other/repo/pull/8');
  observation.resolve({
    ...redObservation,
    url: 'https://github.com/other/repo/pull/8',
    repository: 'other/repo',
    number: 8,
    prState: 'MERGED',
    ciStatus: 'SUCCESS',
    headBranch: 'old',
    checks: [],
  });
  expect(await refresh).toEqual({ success: false, reason: 'stale_observation' });
  expect(
    await workspacePrSnapshotService.find({ workspaceId: 'multi', prId: attached.prId })
  ).toMatchObject({ state: 'NONE' });
});

it('rejects a normalized observation with a mismatched URL without changing either sibling', async () => {
  const target = { workspaceId: 'multi', prId: 'pr-a' };
  const before = await workspacePrSnapshotService.list('multi');
  fetchObservation.mockResolvedValueOnce({
    ...redObservation,
    url: 'https://github.com/org/repo/pull/99',
    number: 99,
  });
  const published = vi.fn();
  prSnapshotService.on(PR_SNAPSHOT_UPDATED, published);
  try {
    expect(await prSnapshotService.refreshPR(target)).toEqual({
      success: false,
      reason: 'stale_observation',
    });
    expect(await workspacePrSnapshotService.list('multi')).toEqual(before);
    expect(published).not.toHaveBeenCalled();
  } finally {
    prSnapshotService.off(PR_SNAPSHOT_UPDATED, published);
  }
});

function detectPR(url: string, workingDir = '/tmp/worktrees/multi') {
  return prDetectionInterceptor.onToolComplete?.(
    {
      toolUseId: 'create-pr',
      toolName: 'Bash',
      input: { command: 'gh pr create --base main --head off-branch --fill' },
      output: { content: url, isError: false },
    },
    {
      workspaceId: 'multi',
      workingDir,
      sessionId: 'session',
      subagentId: 'native-child',
      timestamp: new Date(),
    }
  );
}

it('publishes one attachment event when automatic capture races explicit agent registration', async () => {
  const url = 'https://github.com/org/repo/pull/12';
  fetchObservation.mockResolvedValueOnce({ ...redObservation, url, number: 12 });
  const attached = vi.fn();
  prSnapshotService.on(PR_URL_ATTACHED, attached);
  try {
    await Promise.all([
      detectPR(url),
      prSnapshotService.attachToolDiscoveredPRAndRefresh('multi', '/tmp/worktrees/multi', url),
    ]);
    const rows = await db.prisma.workspacePR.findMany({ where: { workspaceId: 'multi', url } });
    expect(rows).toHaveLength(1);
    expect(attached).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'multi',
      prId: rows[0]!.id,
      prUrl: url,
    });
    expect(
      await prSnapshotService.attachToolDiscoveredPRAndRefresh('multi', '/tmp/worktrees/multi', url)
    ).toEqual({ outcome: 'already_linked', prId: rows[0]!.id, syncStatus: 'synced' });
    expect(attached).toHaveBeenCalledTimes(1);
  } finally {
    prSnapshotService.off(PR_URL_ATTACHED, attached);
  }
});

it('preserves explicit detach when it detects another successful creation result', async () => {
  const url = 'https://github.com/org/repo/pull/13';
  const { prId } = await workspacePrSnapshotService.attach('multi', url);
  await prSnapshotService.detachPR({ workspaceId: 'multi', prId });
  await detectPR(url);
  expect(await workspacePrSnapshotService.find({ workspaceId: 'multi', prId })).toBeNull();
});

it('does not attach from an interceptor running for a stale worktree', async () => {
  const url = 'https://github.com/org/repo/pull/14';
  await detectPR(url, '/tmp/worktrees/replaced');
  expect(await db.prisma.workspacePR.count({ where: { workspaceId: 'multi', url } })).toBe(0);
});

it('keeps the link pending when GitHub cannot refresh the new association', async () => {
  const url = 'https://github.com/org/repo/pull/15';
  fetchObservation.mockRejectedValueOnce(
    new GitHubConnectivityError('offline', new Error('offline'))
  );
  const register = () =>
    prSnapshotService.attachToolDiscoveredPRAndRefresh('multi', '/tmp/worktrees/multi', url);
  const result = await register();
  expect(result).toEqual({ outcome: 'attached', prId: expect.any(String), syncStatus: 'pending' });
  const row = await db.prisma.workspacePR.findFirst({ where: { workspaceId: 'multi', url } });
  expect(row).toMatchObject({ id: expect.any(String), detachedAt: null, syncedAt: null });
  expect(await register()).toEqual({
    outcome: 'already_linked',
    prId: row!.id,
    syncStatus: 'pending',
  });
});

it('does not start a tool-requested refresh after its admitted attachment is committed and the grant ends', async () => {
  const url = 'https://github.com/org/repo/pull/16';
  let active = true;
  const onAttached = () => {
    active = false;
  };
  const fetches = fetchObservation.mock.calls.length;
  prSnapshotService.once(PR_URL_ATTACHED, onAttached);
  try {
    const result = await prSnapshotService.attachToolDiscoveredPRAndRefresh(
      'multi',
      '/tmp/worktrees/multi',
      url,
      () => active
    );
    expect(result).toEqual({
      outcome: 'attached',
      prId: expect.any(String),
      syncStatus: 'pending',
    });
    expect(fetchObservation).toHaveBeenCalledTimes(fetches);
    const row = await db.prisma.workspacePR.findFirst({ where: { workspaceId: 'multi', url } });
    expect(row).toMatchObject({ detachedAt: null, syncedAt: null });
  } finally {
    prSnapshotService.off(PR_URL_ATTACHED, onAttached);
  }
});
