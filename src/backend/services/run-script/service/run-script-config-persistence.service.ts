import { join } from 'node:path';
import { writeFileAtomic } from '@/backend/lib/atomic-file';
import { type ConcurrencyLimit, createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import { createLogger } from '@/backend/services/logger.service';
import {
  projectManagementService,
  workspaceDataService,
  workspaceRunScriptService,
} from '@/backend/services/workspace';
import type { FactoryConfig } from '@/shared/schemas/factory-config.schema';
import { FactoryConfigService } from './factory-config.service';

const logger = createLogger('run-script-config-persistence');
const FACTORY_CONFIG_FILENAME = 'factory-factory.json';

export type RunScriptCommandCache = {
  runScriptCommand: string | null;
  runScriptPostRunCommand: string | null;
  runScriptCleanupCommand: string | null;
};

type WorkspaceRunScriptFields = RunScriptCommandCache & {
  id: string;
  worktreePath: string | null;
};

export type PersistWorkspaceCommands = (
  workspaceId: string,
  commands: RunScriptCommandCache
) => Promise<unknown>;

function commandsFromFactoryConfig(config: FactoryConfig | null): RunScriptCommandCache {
  return {
    runScriptCommand: config?.scripts.run ?? null,
    runScriptPostRunCommand: config?.scripts.postRun ?? null,
    runScriptCleanupCommand: config?.scripts.cleanup ?? null,
  };
}

function commandsFromWorkspace(workspace: WorkspaceRunScriptFields): RunScriptCommandCache {
  return {
    runScriptCommand: workspace.runScriptCommand,
    runScriptPostRunCommand: workspace.runScriptPostRunCommand,
    runScriptCleanupCommand: workspace.runScriptCleanupCommand,
  };
}

function commandsEqual(a: RunScriptCommandCache, b: RunScriptCommandCache): boolean {
  return (
    a.runScriptCommand === b.runScriptCommand &&
    a.runScriptPostRunCommand === b.runScriptPostRunCommand &&
    a.runScriptCleanupCommand === b.runScriptCleanupCommand
  );
}

function writeFactoryConfig(directory: string, content: string): Promise<void> {
  return writeFileAtomic(join(directory, FACTORY_CONFIG_FILENAME), content, {
    createParent: false,
  });
}

class RunScriptConfigPersistenceService {
  private readonly configWrites = new Map<string, ConcurrencyLimit>();

  private async serializeConfigWrite<T>(repoPath: string, write: () => Promise<T>): Promise<T> {
    let limit = this.configWrites.get(repoPath);
    if (!limit) {
      limit = createConcurrencyLimit(1);
      this.configWrites.set(repoPath, limit);
    }
    try {
      return await limit(write);
    } finally {
      if (
        limit.activeCount === 0 &&
        limit.pendingCount === 0 &&
        this.configWrites.get(repoPath) === limit
      ) {
        this.configWrites.delete(repoPath);
      }
    }
  }

  async saveProjectFactoryConfig(projectId: string, config: FactoryConfig): Promise<void> {
    const project = await projectManagementService.findById(projectId);
    if (!project) {
      throw new Error('Project not found');
    }

    await this.serializeConfigWrite(project.repoPath, async () => {
      await writeFactoryConfig(project.repoPath, JSON.stringify(config, null, 2));
      const { errors } = await this.applyProjectConfig(projectId, config);
      if (errors.length > 0) {
        const noun = errors.length === 1 ? 'workspace' : 'workspaces';
        throw new Error(
          `Saved the project file, but updating ${errors.length} ${noun} failed. Use Refresh Workspaces to retry.`
        );
      }
    });
  }

  async refreshFactoryConfigs(projectId: string): Promise<{
    updatedCount: number;
    totalWorkspaces: number;
    errors: Array<{ workspaceId: string; error: string }>;
  }> {
    const project = await projectManagementService.findById(projectId);
    if (!project) {
      throw new Error('Project not found');
    }

    return this.serializeConfigWrite(project.repoPath, async () => {
      const config = await FactoryConfigService.readConfig(project.repoPath);
      return this.applyProjectConfig(projectId, config);
    });
  }

  private async applyProjectConfig(
    projectId: string,
    config: FactoryConfig | null
  ): Promise<{
    updatedCount: number;
    totalWorkspaces: number;
    errors: Array<{ workspaceId: string; error: string }>;
  }> {
    const workspaces = await workspaceDataService.findByProjectId(projectId);
    let updatedCount = 0;
    const errors: Array<{ workspaceId: string; error: string }> = [];

    for (const workspace of workspaces) {
      if (
        !workspace.worktreePath ||
        workspace.status === 'ARCHIVING' ||
        workspace.status === 'ARCHIVED'
      ) {
        continue;
      }

      try {
        const input = {
          workspaceId: workspace.id,
          worktreePath: workspace.worktreePath,
          persistWorkspaceCommands: (id: string, commands: RunScriptCommandCache) =>
            workspaceRunScriptService.setCommands(id, commands),
        };
        if (config) {
          await this.writeWorkspaceConfig({ ...input, config });
        } else {
          await this.syncWorkspaceCommandsFromWorktreeConfig(input);
        }
        updatedCount++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ workspaceId: workspace.id, error: message });
        logger.error('Failed to apply factory config to workspace', {
          workspaceId: workspace.id,
          error: message,
        });
      }
    }

    return { updatedCount, totalWorkspaces: workspaces.length, errors };
  }

  async getFactoryConfig(projectId: string): Promise<FactoryConfig | null> {
    const project = await projectManagementService.findById(projectId);
    if (!project) {
      throw new Error('Project not found');
    }

    try {
      return await FactoryConfigService.readConfig(project.repoPath);
    } catch (error) {
      logger.error('Failed to read factory config', {
        projectId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async syncWorkspaceCommandsFromFactoryConfig(input: {
    workspaceId: string;
    factoryConfig: FactoryConfig | null;
    persistWorkspaceCommands: PersistWorkspaceCommands;
  }): Promise<RunScriptCommandCache> {
    const commands = commandsFromFactoryConfig(input.factoryConfig);
    await input.persistWorkspaceCommands(input.workspaceId, commands);
    return commands;
  }

  async syncWorkspaceCommandsFromWorktreeConfig(input: {
    workspaceId: string;
    worktreePath: string;
    persistWorkspaceCommands: PersistWorkspaceCommands;
  }): Promise<RunScriptCommandCache> {
    const factoryConfig = await FactoryConfigService.readConfig(input.worktreePath);
    return this.syncWorkspaceCommandsFromFactoryConfig({
      workspaceId: input.workspaceId,
      factoryConfig,
      persistWorkspaceCommands: input.persistWorkspaceCommands,
    });
  }

  writeFactoryConfigAndSyncWorkspace(input: {
    workspaceId: string;
    worktreePath: string;
    projectRepoPath?: string | null;
    config: FactoryConfig;
    persistWorkspaceCommands: PersistWorkspaceCommands;
  }): Promise<RunScriptCommandCache> {
    const { projectRepoPath } = input;
    if (!projectRepoPath) {
      return this.writeWorkspaceConfig(input);
    }

    return this.serializeConfigWrite(projectRepoPath, () =>
      this.writeWorkspaceConfig(input, projectRepoPath)
    );
  }

  private async writeWorkspaceConfig(
    input: {
      workspaceId: string;
      worktreePath: string;
      config: FactoryConfig;
      persistWorkspaceCommands: PersistWorkspaceCommands;
    },
    projectRepoPath?: string
  ): Promise<RunScriptCommandCache> {
    const content = JSON.stringify(input.config, null, 2);
    await writeFactoryConfig(input.worktreePath, content);
    if (projectRepoPath && projectRepoPath !== input.worktreePath) {
      await writeFactoryConfig(projectRepoPath, content);
    }

    return this.syncWorkspaceCommandsFromFactoryConfig({ ...input, factoryConfig: input.config });
  }

  async reconcileWorkspaceCommandCache(input: {
    workspace: WorkspaceRunScriptFields;
    persistWorkspaceCommands: PersistWorkspaceCommands;
  }): Promise<RunScriptCommandCache> {
    const workspace = input.workspace;
    if (!workspace.worktreePath) {
      return commandsFromWorkspace(workspace);
    }

    const factoryConfig = await FactoryConfigService.readConfig(workspace.worktreePath);
    const canonicalCommands = commandsFromFactoryConfig(factoryConfig);
    const cachedCommands = commandsFromWorkspace(workspace);

    if (commandsEqual(canonicalCommands, cachedCommands)) {
      return canonicalCommands;
    }

    await input.persistWorkspaceCommands(workspace.id, canonicalCommands);
    logger.info('Repaired run-script command cache drift from factory config', {
      workspaceId: workspace.id,
      hadRunScriptBefore: !!cachedCommands.runScriptCommand,
      hasRunScriptAfter: !!canonicalCommands.runScriptCommand,
    });

    return canonicalCommands;
  }
}

export const runScriptConfigPersistenceService = new RunScriptConfigPersistenceService();
