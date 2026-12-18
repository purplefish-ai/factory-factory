import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';

const db = useIntegrationDatabase();
let periodicTaskAccessor: typeof import('./periodic-task.accessor').periodicTaskAccessor;
beforeAll(async () => {
  ({ periodicTaskAccessor } = await vi.importActual<typeof import('./periodic-task.accessor')>(
    './periodic-task.accessor'
  ));
}, 30_000);
afterEach(async () => {
  await db.prisma.periodicTaskExecution.deleteMany();
  await db.prisma.periodicTask.deleteMany();
  await db.prisma.seededTask.deleteMany();
  await clearIntegrationDatabase(db.prisma);
});

const input = (projectId: string) => ({
  projectId,
  name: 'Weekly activity report',
  prompt: 'Report',
  cadence: 'WEEKLY' as const,
  scheduledTime: '08:00',
  timezone: 'UTC',
  isEnabled: false,
  runOnCreate: false,
});

it('creates the task once, disabled, and never again after it is deleted or renamed', async () => {
  const project = await db.prisma.project.create({
    data: { name: 'cos', slug: 'cos', repoPath: '/repo', worktreeBasePath: '/worktrees' },
  });
  expect(await periodicTaskAccessor.createOnceForProject(input(project.id))).toBe(true);
  expect(await periodicTaskAccessor.createOnceForProject(input(project.id))).toBe(false);
  const [task] = await db.prisma.periodicTask.findMany({ where: { projectId: project.id } });
  expect(task).toMatchObject({ isEnabled: false, cadence: 'WEEKLY' });

  await db.prisma.periodicTask.update({ where: { id: task?.id }, data: { name: 'Mine' } });
  expect(await periodicTaskAccessor.createOnceForProject(input(project.id))).toBe(false);
  expect(await db.prisma.periodicTask.count()).toBe(1);

  await db.prisma.periodicTask.deleteMany();
  expect(await periodicTaskAccessor.createOnceForProject(input(project.id))).toBe(false);
  expect(await db.prisma.periodicTask.count()).toBe(0);
});

it('writes neither the marker nor the task when the create fails', async () => {
  // No such project: the task's foreign key rejects it, and the marker rolls back with it.
  await expect(periodicTaskAccessor.createOnceForProject(input('missing'))).rejects.toThrow();
  expect(await db.prisma.seededTask.count()).toBe(0);
});

it('treats an existing task of that name as the seeded one and leaves it alone', async () => {
  const project = await db.prisma.project.create({
    data: { name: 'cos2', slug: 'cos2', repoPath: '/repo', worktreeBasePath: '/worktrees' },
  });
  await db.prisma.periodicTask.create({
    data: {
      projectId: project.id,
      name: 'Weekly activity report',
      prompt: 'Mine',
      cadence: 'DAILY',
      nextRunAt: new Date(0),
    },
  });
  expect(await periodicTaskAccessor.createOnceForProject(input(project.id))).toBe(false);
  expect(await db.prisma.periodicTask.findMany({ where: { projectId: project.id } })).toHaveLength(
    1
  );
  expect(await db.prisma.seededTask.count({ where: { projectId: project.id } })).toBe(1);
});
