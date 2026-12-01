import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  clearIntegrationDatabase,
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import type { WorkspaceStatus } from '@prisma-gen/client';

let db: IntegrationDatabase;
let accessor: typeof import('@/backend/services/workspace/resources/workspace-archive-recovery.accessor').workspaceArchiveRecoveryAccessor;
let lease: typeof import('./archive-lease.service').workspaceArchiveLeaseService;
let staleAfterMs: number;

beforeAll(async () => {
  db = await createIntegrationDatabase();
  ({ workspaceArchiveRecoveryAccessor: accessor } = await vi.importActual<
    typeof import('@/backend/services/workspace/resources/workspace-archive-recovery.accessor')
  >('@/backend/services/workspace/resources/workspace-archive-recovery.accessor'));
  ({ workspaceArchiveLeaseService: lease, ARCHIVE_LEASE_STALE_MS: staleAfterMs } =
    await vi.importActual<typeof import('./archive-lease.service')>('./archive-lease.service'));
}, 30_000);
afterEach(async () => {
  await db.prisma.workspace.deleteMany();
  await clearIntegrationDatabase(db.prisma);
});
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

async function workspace(id: string, status: WorkspaceStatus, updatedAt: Date, projectId = 'p') {
  await db.prisma.project.upsert({
    where: { id: projectId },
    create: {
      id: projectId,
      name: projectId,
      slug: projectId,
      repoPath: `/repo/${projectId}`,
      worktreeBasePath: `/wt/${projectId}`,
    },
    update: {},
  });
  await db.prisma.workspace.create({ data: { id, projectId, name: id, status } });
  // Prisma sets `updatedAt` itself on create; move it to the lease time under test.
  await db.prisma.workspace.update({ where: { id }, data: { updatedAt } });
  return (await db.prisma.workspace.findUniqueOrThrow({ where: { id } })).updatedAt;
}

const readUpdatedAt = async (id: string) =>
  (await db.prisma.workspace.findUniqueOrThrow({ where: { id } })).updatedAt;

it('lets exactly one of two concurrent claims win a stale row both observed', async () => {
  const observed = await workspace('stale', 'ARCHIVING', new Date(Date.now() - 10 * 60_000));

  const claims = await Promise.all([
    lease.claim('stale', observed, null, false),
    lease.claim('stale', observed, null, false),
  ]);

  const winners = claims.filter((stamp) => stamp !== null);
  expect(winners).toHaveLength(1);
  expect(await readUpdatedAt('stale')).toEqual(winners[0]?.updatedAt);
  expect(lease.isStale(await readUpdatedAt('stale'))).toBe(false);
});

it('refuses a claim once anyone has written the row, or once it left ARCHIVING', async () => {
  const observed = await workspace('renewed', 'ARCHIVING', new Date(Date.now() - 10 * 60_000));
  await db.prisma.workspace.update({ where: { id: 'renewed' }, data: { name: 'renamed' } });
  await expect(lease.claim('renewed', observed, null, false)).resolves.toBeNull();

  const failedAt = await workspace('failed', 'FAILED', new Date(Date.now() - 10 * 60_000));
  await expect(lease.claim('failed', failedAt, null, false)).resolves.toBeNull();
  expect(await readUpdatedAt('failed')).toEqual(failedAt);
});

it('renews only an ARCHIVING row', async () => {
  const old = new Date(Date.now() - 10 * 60_000);
  await workspace('archiving', 'ARCHIVING', old);
  await workspace('archived', 'ARCHIVED', old);
  const claim = await lease.claim('archiving', old, null, false);
  if (!claim) {
    throw new Error('Expected claim');
  }
  await db.prisma.workspace.update({
    where: { id: 'archiving' },
    data: { name: 'unrelated write' },
  });
  // Supply a matching token on the archived row to isolate the status predicate.
  await db.prisma.workspace.update({
    where: { id: 'archived' },
    data: { archiveAttemptId: claim.attemptId, updatedAt: old },
  });
  const renewedAt = new Date();

  expect(await accessor.renewArchiving('archiving', claim.attemptId, renewedAt)).toBe(true);
  expect(await accessor.renewArchiving('archived', claim.attemptId, renewedAt)).toBe(false);
  expect(await readUpdatedAt('archiving')).toEqual(renewedAt);
  expect(await readUpdatedAt('archived')).toEqual(old);
});

it('fences renewal, removal and settlement by an overtaken token', async () => {
  await workspace('owned', 'READY', new Date(0));
  const { workspaceStateMachine } =
    await vi.importActual<typeof import('./state-machine.service')>('./state-machine.service');
  const worktreePath = join(db.tempDir, 'worktrees', 'owned');
  mkdirSync(worktreePath, { recursive: true });
  execFileSync('git', ['init', '--quiet'], { cwd: worktreePath });
  await db.prisma.project.update({
    where: { id: 'p' },
    data: { repoPath: worktreePath, worktreeBasePath: join(db.tempDir, 'worktrees') },
  });
  await db.prisma.workspace.update({ where: { id: 'owned' }, data: { worktreePath } });
  const first = await workspaceStateMachine.startArchivingWithSourceStatus('owned');
  const second = await lease.claim('owned', first.workspace.updatedAt, first.attemptId, false);
  if (!second) {
    throw new Error('Expected takeover');
  }
  expect(await accessor.renewArchiving('owned', first.attemptId, new Date())).toBe(false);
  expect(await lease.ownsAttempt('owned', first.attemptId)).toBe(false);
  expect(await lease.ownsAttempt('owned', second.attemptId)).toBe(true);
  expect(await lease.checkpointRemoval('owned', first.attemptId)).toBe(false);
  await expect(workspaceStateMachine.markArchived('owned', first.attemptId)).rejects.toThrow(
    'lost ownership'
  );
  await expect(
    workspaceStateMachine.transition('owned', 'FAILED', { archiveAttemptId: first.attemptId })
  ).rejects.toThrow('lost ownership');
  // A snapshot can succeed with no ref (an unborn, clean worktree). Its removal
  // checkpoint must still survive a crash and a further takeover.
  const { workspaceDataService } =
    await vi.importActual<typeof import('./data.service')>('./data.service');
  const { worktreeLifecycleService } = await vi.importActual<
    typeof import('../worktree/worktree-lifecycle.service')
  >('../worktree/worktree-lifecycle.service');
  const owned = await workspaceDataService.findByIdWithProject('owned');
  if (!owned) {
    throw new Error('Expected worktree');
  }
  await worktreeLifecycleService.snapshotWorkspaceWorktree(owned, {});
  expect(
    execFileSync('git', ['for-each-ref', 'refs/factory-factory/archive/owned'], {
      cwd: worktreePath,
      encoding: 'utf8',
    })
  ).toBe('');
  expect(await lease.checkpointRemoval('owned', second.attemptId)).toBe(true);
  const beforeCrash = await db.prisma.workspace.findUniqueOrThrow({ where: { id: 'owned' } });
  expect(beforeCrash.archiveIncomplete).toBe(true);
  const third = await lease.claim(
    'owned',
    beforeCrash.updatedAt,
    second.attemptId,
    beforeCrash.archiveIncomplete
  );
  if (!third) {
    throw new Error('Expected takeover after checkpoint');
  }
  expect(third.archiveIncomplete).toBe(true);
  await expect(workspaceStateMachine.markArchived('owned', third.attemptId)).resolves.toMatchObject(
    {
      status: 'ARCHIVED',
      archiveAttemptId: null,
      archiveIncomplete: false,
    }
  );
});

it('lists only ARCHIVING rows whose lease is stale, oldest first and bounded', async () => {
  const now = Date.now();
  await workspace('older', 'ARCHIVING', new Date(now - 3 * staleAfterMs));
  await workspace('old', 'ARCHIVING', new Date(now - 2 * staleAfterMs));
  await workspace('oldest', 'ARCHIVING', new Date(now - 4 * staleAfterMs));
  await workspace('fresh', 'ARCHIVING', new Date(now - staleAfterMs / 2));
  await workspace('failed', 'FAILED', new Date(now - 4 * staleAfterMs));

  expect(await lease.findStaleIds(2)).toEqual(['oldest', 'older']);
  expect(await lease.findStaleIds(10)).toEqual(['oldest', 'older', 'old']);
});

it('lists a lease exactly at the threshold, which isStale also counts as stale', async () => {
  const now = Date.now();
  await workspace('boundary', 'ARCHIVING', new Date(now - staleAfterMs));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now);
    expect(lease.isStale(new Date(now - staleAfterMs))).toBe(true);
    expect(await lease.findStaleIds(10)).toEqual(['boundary']);
    expect(await lease.claim('boundary', new Date(now - staleAfterMs), null, false)).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('finds archived workspaces only among the given IDs of the given project', async () => {
  const at = new Date();
  await workspace('a-archived', 'ARCHIVED', at, 'a');
  await workspace('a-ready', 'READY', at, 'a');
  await workspace('a-unlisted', 'ARCHIVED', at, 'a');
  await workspace('b-archived', 'ARCHIVED', at, 'b');

  expect(
    await accessor.findArchivedIds('a', ['a-archived', 'a-ready', 'b-archived', 'missing'])
  ).toEqual(new Set(['a-archived']));
});
