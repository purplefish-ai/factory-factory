import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  clearIntegrationDatabase,
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { Context } from './trpc';

let db: IntegrationDatabase;
let context: Context;
let projectRouter: typeof import('./project.trpc').projectRouter;
let workspaceRouter: typeof import('./workspace.trpc').workspaceRouter;
let factoryConfigService: typeof import('@/backend/services/run-script').FactoryConfigService;

beforeAll(async () => {
  db = await createIntegrationDatabase();
  const runScript = await vi.importActual<typeof import('@/backend/services/run-script')>(
    '@/backend/services/run-script'
  );
  const { projectManagementService } = await vi.importActual<
    typeof import('@/backend/services/workspace')
  >('@/backend/services/workspace');
  ({ projectRouter } = await vi.importActual<typeof import('./project.trpc')>('./project.trpc'));
  ({ workspaceRouter } =
    await vi.importActual<typeof import('./workspace.trpc')>('./workspace.trpc'));
  factoryConfigService = runScript.FactoryConfigService;
  context = unsafeCoerce({
    appContext: {
      services: {
        projectManagementService,
        runScriptConfigPersistenceService: runScript.runScriptConfigPersistenceService,
        configService: { getCorsConfig: () => ({ allowedOrigins: [] }) },
      },
    },
  });
}, 30_000);

afterEach(async () => {
  await clearIntegrationDatabase(db.prisma);
  await rm(join(db.tempDir, 'project'), { recursive: true, force: true });
});

afterAll(async () => {
  if (db) {
    await destroyIntegrationDatabase(db);
  }
});

const staleConfig = { scripts: { run: 'echo before', postRun: 'echo obsolete' } };
const updatedConfig = {
  scripts: { setup: 'echo setup', run: 'echo after', cleanup: 'echo cleanup' },
};

async function seedProject() {
  const worktreeBasePath = join(db.tempDir, 'project');
  const repoPath = join(worktreeBasePath, 'repo');
  await mkdir(repoPath, { recursive: true });
  const project = await db.prisma.project.create({
    data: { name: 'Project', slug: 'project', repoPath, worktreeBasePath },
  });
  return project;
}

function seedWorkspace(projectId: string, name: string, worktreePath: string | null) {
  return db.prisma.workspace.create({
    data: {
      projectId,
      name,
      worktreePath,
      runScript: { create: { command: 'echo before', postRunCommand: 'echo obsolete' } },
    },
  });
}

async function createStaleWorktree(path: string) {
  await mkdir(path);
  await writeFile(join(path, 'factory-factory.json'), JSON.stringify(staleConfig));
}

function cachedCommands(workspaceId: string) {
  return db.prisma.workspaceRunScript.findUniqueOrThrow({ where: { workspaceId } });
}

it('saves Admin config to the repo, existing worktrees, and their command caches', async () => {
  const project = await seedProject();
  const worktreePath = join(project.worktreeBasePath, 'existing');
  await createStaleWorktree(worktreePath);
  const existing = await seedWorkspace(project.id, 'existing', worktreePath);
  const uninitialized = await seedWorkspace(project.id, 'uninitialized', null);

  const caller = projectRouter.createCaller(context);
  await expect(
    caller.saveFactoryConfig({ projectId: project.id, config: updatedConfig })
  ).resolves.toEqual({ success: true });

  await expect(factoryConfigService.readConfig(project.repoPath)).resolves.toEqual(updatedConfig);
  await expect(factoryConfigService.readConfig(worktreePath)).resolves.toEqual(updatedConfig);
  await expect(cachedCommands(existing.id)).resolves.toMatchObject({
    command: 'echo after',
    postRunCommand: null,
    cleanupCommand: 'echo cleanup',
  });
  await expect(cachedCommands(uninitialized.id)).resolves.toMatchObject({ command: 'echo before' });

  await expect(
    workspaceRouter.createCaller(context).refreshFactoryConfigs({ projectId: project.id })
  ).resolves.toEqual({ updatedCount: 1, totalWorkspaces: 2, errors: [] });
  await expect(cachedCommands(existing.id)).resolves.toMatchObject({ command: 'echo after' });
});

it('reports incomplete propagation and lets Refresh Workspaces retry from the saved config', async () => {
  const project = await seedProject();
  const missingPath = join(project.worktreeBasePath, 'missing');
  const healthyPath = join(project.worktreeBasePath, 'healthy');
  await createStaleWorktree(healthyPath);
  const healthy = await seedWorkspace(project.id, 'healthy', healthyPath);
  const missing = await seedWorkspace(project.id, 'missing', missingPath);

  await expect(
    projectRouter.createCaller(context).saveFactoryConfig({
      projectId: project.id,
      config: updatedConfig,
    })
  ).rejects.toThrow('1 workspace');

  await expect(factoryConfigService.readConfig(project.repoPath)).resolves.toEqual(updatedConfig);
  await expect(cachedCommands(healthy.id)).resolves.toMatchObject({ command: 'echo after' });
  await expect(cachedCommands(missing.id)).resolves.toMatchObject({ command: 'echo before' });

  await createStaleWorktree(missingPath);
  await expect(
    workspaceRouter.createCaller(context).refreshFactoryConfigs({ projectId: project.id })
  ).resolves.toEqual({ updatedCount: 2, totalWorkspaces: 2, errors: [] });

  await expect(factoryConfigService.readConfig(missingPath)).resolves.toEqual(updatedConfig);
  await expect(cachedCommands(missing.id)).resolves.toMatchObject({ command: 'echo after' });
});

it('requires a trusted local caller to reapply executable config to worktrees', async () => {
  const caller = workspaceRouter.createCaller({
    ...context,
    requestTrust: { isLocal: false, remoteAddress: '203.0.113.10' },
  });
  await expect(caller.refreshFactoryConfigs({ projectId: 'p1' })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
});

it('rejects a save for an unknown project', async () => {
  await expect(
    projectRouter.createCaller(context).saveFactoryConfig({
      projectId: 'missing',
      config: updatedConfig,
    })
  ).rejects.toThrow('Project not found');
});
