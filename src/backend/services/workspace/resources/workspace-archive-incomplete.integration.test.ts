import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';

const db = useIntegrationDatabase();
let workspaceAccessor: typeof import('./workspace.accessor').workspaceAccessor;

beforeAll(async () => {
  ({ workspaceAccessor } =
    await vi.importActual<typeof import('./workspace.accessor')>('./workspace.accessor'));
}, 30_000);
afterEach(async () => {
  await db.prisma.workspace.deleteMany();
  await clearIntegrationDatabase(db.prisma);
});

async function createFailedWorkspace(initErrorMessage: string | null, archiveIncomplete = false) {
  const project = await db.prisma.project.create({
    data: { name: 'P', slug: `p-${Math.random()}`, repoPath: '/repo', worktreeBasePath: '/wt' },
  });
  const workspace = await workspaceAccessor.create({ projectId: project.id, name: 'W' });
  await db.prisma.workspace.update({
    where: { id: workspace.id },
    data: { status: 'FAILED', initErrorMessage, archiveIncomplete },
  });
  return workspace.id;
}

it.each([
  ['retry setup', 'startProvisioningRetryIfAllowed'],
  ['recreate the worktree', 'resetToNewIfAllowed'],
] as const)('a racing %s cannot restart an incomplete archive', async (_name, method) => {
  const incomplete = await createFailedWorkspace(
    'Archive incomplete: remove failed. Archive again to finish.',
    true
  );
  const withoutMessage = await createFailedWorkspace(null);
  const setupFailure = await createFailedWorkspace('Archive incomplete: setup script failed');

  await expect(workspaceAccessor[method](incomplete, 3)).resolves.toEqual({ count: 0 });
  await expect(workspaceAccessor[method](withoutMessage, 3)).resolves.toEqual({
    count: 1,
  });
  await expect(workspaceAccessor[method](setupFailure, 3)).resolves.toEqual({ count: 1 });
  expect(await db.prisma.workspace.findUnique({ where: { id: incomplete } })).toMatchObject({
    status: 'FAILED',
    initRetryCount: 0,
  });
});
