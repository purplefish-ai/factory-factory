import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';

const db = useIntegrationDatabase();
let accessor: typeof import('./workspace-branch-cleanup.accessor').workspaceBranchCleanupAccessor;

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

beforeAll(async () => {
  ({ workspaceBranchCleanupAccessor: accessor } = await vi.importActual<
    typeof import('./workspace-branch-cleanup.accessor')
  >('./workspace-branch-cleanup.accessor'));
}, 30_000);
afterEach(async () => {
  await db.prisma.workspace.deleteMany();
  await clearIntegrationDatabase(db.prisma);
});

async function workspaceWith(
  prs: Array<{
    state: 'MERGED' | 'OPEN';
    observation: unknown;
    detachedAt?: Date;
  }>
) {
  const project = await db.prisma.project.create({
    data: { name: 'p', slug: 'p', repoPath: '/repo', worktreeBasePath: '/worktrees' },
  });
  const workspace = await db.prisma.workspace.create({
    data: { projectId: project.id, name: 'W', status: 'READY' },
  });
  for (const [index, pr] of prs.entries()) {
    await db.prisma.workspacePR.create({
      data: {
        workspaceId: workspace.id,
        url: `https://github.com/o/r/pull/${index + 1}`,
        state: pr.state,
        detachedAt: pr.detachedAt,
        observation: pr.observation as never,
      },
    });
  }
  return workspace.id;
}

it('returns the recorded head of attached, merged pull requests only', async () => {
  const id = await workspaceWith([
    { state: 'MERGED', observation: { headSha: SHA } },
    { state: 'OPEN', observation: { headSha: OTHER_SHA } },
    { state: 'MERGED', observation: { headSha: OTHER_SHA }, detachedAt: new Date() },
  ]);
  await expect(accessor.listMergedPrHeadShas(id)).resolves.toEqual([SHA]);
});

it('grants nothing when the observation or its SHA is missing or malformed', async () => {
  const id = await workspaceWith([
    { state: 'MERGED', observation: undefined },
    { state: 'MERGED', observation: { headSha: 'not-a-sha' } },
    { state: 'MERGED', observation: { other: 1 } },
  ]);
  await expect(accessor.listMergedPrHeadShas(id)).resolves.toEqual([]);
});
