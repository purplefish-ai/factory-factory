import { beforeEach, expect, it, vi } from 'vitest';
import { GitHubConnectivityError } from '@/backend/lib/github-cli-error';
import type { GitHubWorkspaceBridge } from './bridges';
import { prFetchCoordinator } from './pr-fetch-coordinator';
import { PR_URL_ATTACHED, prSnapshotService } from './pr-snapshot.service';

const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock('@/backend/services/logger.service', () => ({ createLogger: () => logger }));

vi.mock('./github-cli.service', () => {
  throw new Error('Snapshot attachment must not import the GitHub CLI dependency graph');
});

const url = 'https://github.com/org/repo/pull/1';
const row = {
  id: 'p',
  workspaceId: 'w',
  url,
  revision: 0,
  number: 1,
  state: 'OPEN' as const,
  reviewState: null,
  ciStatus: 'PENDING' as const,
};
const bridge = {
  listPRs: vi.fn(),
  findPR: vi.fn(),
  attachPR: vi.fn(),
  attachToolDiscoveredPR: vi.fn(),
  detachPR: vi.fn(),
  attachDiscoveredPRsIfClaimMatches: vi.fn(),
  findPRContext: vi.fn(),
} satisfies GitHubWorkspaceBridge;
const observe = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  prFetchCoordinator.clear();
  prSnapshotService.removeAllListeners();
  prSnapshotService.configure({ workspace: bridge, observe });
  bridge.findPRContext.mockResolvedValue({ branchName: 'branch', prUrl: url });
  bridge.findPR.mockResolvedValue(row);
  bridge.listPRs.mockResolvedValue([row]);
  bridge.attachPR.mockResolvedValue({ prId: 'p', created: true, reattached: false });
  observe.mockResolvedValue({ applied: true, fetched: true });
});
it('rejects attachment for a missing workspace', async () => {
  bridge.findPRContext.mockResolvedValue(null);
  expect(await prSnapshotService.attachAndRefreshPR('w', url)).toEqual({
    success: false,
    reason: 'workspace_not_found',
  });
  expect(bridge.attachPR).not.toHaveBeenCalled();
});
it('keeps an attachment visible when the subsequent observation fails', async () => {
  observe.mockResolvedValue({ applied: false, fetched: true });
  const listener = vi.fn();
  prSnapshotService.on(PR_URL_ATTACHED, listener);
  expect(await prSnapshotService.attachAndRefreshPR('w', url)).toMatchObject({
    success: false,
    prId: 'p',
  });
  expect(listener).toHaveBeenCalledWith({ workspaceId: 'w', prId: 'p', prUrl: url });
});
it('routes manual refresh through the same full observation pipeline', async () => {
  expect(await prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).toMatchObject({
    success: true,
  });
  expect(observe).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w', prId: 'p' }, { force: true });
});
it('forces explicit workspace refreshes past every automatic throttle', async () => {
  await prFetchCoordinator.coordinate({ workspaceId: 'w', prId: 'p' }, async () => true);
  expect(await prSnapshotService.refreshWorkspace('w', { force: true })).toMatchObject({
    success: true,
  });
  expect(observe).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w', prId: 'p' }, { force: true });
});
it('leaves automatic workspace refreshes unforced so observation throttles apply', async () => {
  expect(await prSnapshotService.refreshWorkspace('w', { force: false })).toMatchObject({
    success: true,
    snapshot: { prState: 'OPEN' },
  });
  expect(observe).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w', prId: 'p' });
});
it('defers automatic refreshes to the shared PR fetch coordinator', async () => {
  // A scheduler fetch for this PR completed within the coordinator cooldown.
  await prFetchCoordinator.coordinate({ workspaceId: 'w', prId: 'p' }, async () => true);
  expect(await prSnapshotService.refreshWorkspace('w', { force: false })).toMatchObject({
    success: true,
    snapshot: { prState: 'OPEN' },
  });
  expect(observe).not.toHaveBeenCalled();
});
it('keeps a rejected automatic observation eligible for the next attempt', async () => {
  observe.mockResolvedValueOnce({ applied: false, fetched: true });
  expect(await prSnapshotService.refreshWorkspace('w', { force: false })).toEqual({
    success: false,
    reason: 'stale_observation',
  });
  await prSnapshotService.refreshWorkspace('w', { force: false });
  expect(observe).toHaveBeenCalledTimes(2);
});
it('reports retryable network failures and recovers on the next refresh', async () => {
  observe.mockRejectedValueOnce(
    new GitHubConnectivityError(
      'error connecting to api.github.com',
      new Error('connection failed')
    )
  );
  expect(await prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).toEqual({
    success: false,
    reason: 'fetch_failed',
  });
  expect(logger.warn).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ workspaceId: 'w', prId: 'p' })
  );
  expect(logger.error).not.toHaveBeenCalled();
  expect(await prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).toMatchObject({
    success: true,
  });
});

it('keeps unexpected observation failures visible as errors', async () => {
  observe.mockRejectedValueOnce(new Error('invalid observation'));
  expect(await prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).toEqual({
    success: false,
    reason: 'error',
  });
  expect(logger.error).toHaveBeenCalled();
});

it.each(['lookup', 'persistence', 'readback'])(
  'keeps %s storage connection failures visible as errors',
  async (stage) => {
    const failure = new Error('database connection lost');
    if (stage === 'lookup') {
      bridge.findPR.mockRejectedValueOnce(failure);
    } else if (stage === 'persistence') {
      observe.mockRejectedValueOnce(failure);
    } else {
      bridge.findPR.mockResolvedValueOnce(row).mockRejectedValueOnce(failure);
    }
    await expect(prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).resolves.toEqual({
      success: false,
      reason: 'error',
    });
    expect(logger.error).toHaveBeenCalledWith('Failed to refresh PR', failure, {
      workspaceId: 'w',
      prId: 'p',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  }
);
it('refreshes every explicit association and reports a sibling failure', async () => {
  bridge.listPRs.mockResolvedValue([row, { ...row, id: 'p2' }]);
  observe
    .mockResolvedValueOnce({ applied: false, fetched: true })
    .mockResolvedValueOnce({ applied: true, fetched: true });
  expect(await prSnapshotService.refreshWorkspace('w', { force: true })).toMatchObject({
    success: false,
  });
  expect(observe).toHaveBeenCalledTimes(2);
});
it('does not attach discovery results when their claim is stale', async () => {
  bridge.attachDiscoveredPRsIfClaimMatches.mockResolvedValue([]);
  expect(
    await prSnapshotService.attachDiscoveredPRAndRefresh('w', url, {
      branchName: 'branch',
      githubOwner: 'org',
      githubRepo: 'repo',
      checkedAt: new Date(),
      retryCount: 1,
      nextCheckAt: new Date(),
    })
  ).toEqual({ success: false, reason: 'claim_stale' });
  expect(observe).not.toHaveBeenCalled();
});
it('detaches only the explicit target', async () => {
  bridge.detachPR.mockResolvedValue({ removed: true, dispatchReleased: false });
  expect(await prSnapshotService.detachPR({ workspaceId: 'w', prId: 'p' })).toEqual({
    removed: true,
    dispatchReleased: false,
  });
  expect(bridge.detachPR).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'w', prId: 'p' });
});
it('returns an error result when listing associations fails', async () => {
  bridge.listPRs.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(prSnapshotService.refreshWorkspace('w', { force: true })).resolves.toEqual({
    success: false,
    reason: 'error',
  });
});
it('returns an error result when a discovery attachment fails', async () => {
  bridge.attachDiscoveredPRsIfClaimMatches.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(
    prSnapshotService.attachDiscoveredPRAndRefresh('w', url, {
      branchName: 'branch',
      githubOwner: 'org',
      githubRepo: 'repo',
      checkedAt: new Date(),
      retryCount: 1,
      nextCheckAt: new Date(),
    })
  ).resolves.toEqual({ success: false, reason: 'error' });
});

it('returns the accepted association fields rather than its pre-refresh cache', async () => {
  bridge.findPR.mockResolvedValueOnce({ ...row, state: 'NONE' }).mockResolvedValueOnce({
    ...row,
    state: 'MERGED',
    ciStatus: 'SUCCESS',
  });
  expect(await prSnapshotService.refreshPR({ workspaceId: 'w', prId: 'p' })).toEqual({
    success: true,
    snapshot: {
      prNumber: 1,
      prState: 'MERGED',
      prCiStatus: 'SUCCESS',
      prReviewState: null,
    },
  });
});
