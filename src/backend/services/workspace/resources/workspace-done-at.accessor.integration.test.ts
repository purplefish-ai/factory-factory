import { beforeAll, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { workspaceAccessor } from './workspace.accessor';

const db = useIntegrationDatabase();
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

beforeAll(async () => {
  await db.prisma.project.create({
    data: { id: 'p', name: 'P', slug: 'p', repoPath: '/tmp/p', worktreeBasePath: '/tmp/w' },
  });
}, 30_000);

it('stores and clears the Done entry without touching updatedAt', async () => {
  const updatedAt = new Date('2026-12-01T00:00:00.000Z');
  await db.prisma.workspace.create({ data: { id: 'ws', projectId: 'p', name: 'ws', updatedAt } });
  const read = () =>
    db.prisma.workspace.findUniqueOrThrow({
      where: { id: 'ws' },
      select: { doneAt: true, updatedAt: true },
    });
  expect(await read()).toEqual({ doneAt: null, updatedAt });

  const doneAt = new Date('2026-12-15T10:00:00.123Z');
  await workspaceAccessor.setDoneAt('ws', doneAt);
  expect(await read()).toEqual({ doneAt, updatedAt });

  await workspaceAccessor.setDoneAt('ws', null);
  expect(await read()).toEqual({ doneAt: null, updatedAt });
});
