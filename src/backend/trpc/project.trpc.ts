import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import { searchFilesRecursive } from '@/backend/lib/file-helpers';
import { gitCommandC } from '@/backend/lib/shell';
import { toPublicProject } from '@/backend/orchestration/project-query-projection';
import { IssueProvider } from '@/shared/core/enums';
import { parseGithubUrl } from '@/shared/github-url';
import { FactoryConfigSchema } from '@/shared/schemas/factory-config.schema';
import { IssueTrackerConfigSchema } from '@/shared/schemas/issue-tracker-config.schema';
import { publicProcedure, router, trustedLocalProcedure } from './trpc';

function parseCommandFileDescription(filePath: string): string {
  try {
    const content = readFileSync(filePath, 'utf-8');
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match) {
      return '';
    }
    const descLine = match[1]?.split(/\r?\n/).find((l) => l.startsWith('description:'));
    return descLine ? descLine.slice('description:'.length).trim() : '';
  } catch {
    return '';
  }
}

function resolveContainedRegularFile(rootReal: string, filePath: string): string | null {
  try {
    const fileReal = realpathSync(filePath);
    const rel = relative(rootReal, fileReal);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return null;
    }
    if (!statSync(fileReal).isFile()) {
      return null;
    }
    return fileReal;
  } catch {
    return null;
  }
}

function scanSlashCommandDirs(
  dirs: { dir: string; containmentRoot?: string }[]
): { name: string; description: string }[] {
  const seen = new Set<string>();
  const commands: { name: string; description: string }[] = [];
  for (const { dir, containmentRoot } of dirs) {
    let files: string[];
    let rootReal: string;
    try {
      rootReal = containmentRoot ? realpathSync(containmentRoot) : realpathSync(dir);
      files = readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const file of files) {
      const filePath = join(dir, file);
      const fileReal = resolveContainedRegularFile(rootReal, filePath);
      if (!fileReal) {
        continue;
      }
      const name = basename(file, '.md');
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      commands.push({ name, description: parseCommandFileDescription(fileReal) });
    }
  }
  return commands;
}

async function getBranchMap(repoPath: string, refPrefix: string): Promise<Map<string, string>> {
  const result = await gitCommandC(repoPath, [
    'for-each-ref',
    '--format=%(refname:short) %(objectname)',
    refPrefix,
  ]);
  if (result.code !== 0) {
    throw new Error(`Failed to list branches: ${result.stderr || result.stdout}`);
  }

  const branchMap = new Map<string, string>();
  const lines = result.stdout.split('\n').filter(Boolean);
  for (const line of lines) {
    const firstSpace = line.indexOf(' ');
    if (firstSpace === -1) {
      continue;
    }
    const name = line.slice(0, firstSpace);
    const sha = line.slice(firstSpace + 1).trim();
    if (name && sha) {
      branchMap.set(name, sha);
    }
  }

  return branchMap;
}

function buildRemoteEntries(
  localMap: Map<string, string>,
  remoteMap: Map<string, string>
): Array<{ name: string; displayName: string; refType: 'remote' }> {
  const entries: Array<{ name: string; displayName: string; refType: 'remote' }> = [];

  for (const [fullName, sha] of remoteMap.entries()) {
    if (fullName === 'origin/HEAD') {
      continue;
    }
    const shortName = fullName.replace(/^origin\//, '');
    const localSha = localMap.get(shortName);
    if (localSha && localSha === sha) {
      continue;
    }
    entries.push({
      name: fullName,
      displayName: localSha ? fullName : shortName,
      refType: 'remote',
    });
  }

  return entries;
}

export const projectRouter = router({
  // List all projects
  list: publicProcedure
    .input(
      z
        .object({
          isArchived: z.boolean().optional(),
          includeBoardCounts: z.boolean().optional(),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().min(0).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const { projectManagementService } = ctx.appContext.services;
      const projects = await projectManagementService.list(input);
      const limit = createConcurrencyLimit(4);
      return Promise.all(
        projects.map((project) =>
          limit(async () => {
            const boardCounts = input?.includeBoardCounts
              ? await ctx.appContext.services.workspaceQueryService
                  .boardCountsForProject(project.id)
                  .catch((error: unknown) => {
                    ctx.appContext.services
                      .createLogger('project-router')
                      .warn('Failed to load project board counts', {
                        projectId: project.id,
                        error,
                      });
                    return undefined;
                  })
              : undefined;
            return { ...toPublicProject(project), ...(boardCounts ? { boardCounts } : {}) };
          })
        )
      );
    }),

  // Get project by ID
  getById: publicProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const { projectManagementService } = ctx.appContext.services;
    const project = await projectManagementService.findById(input.id);
    if (!project) {
      throw new Error(`Project not found: ${input.id}`);
    }
    return toPublicProject(project);
  }),

  // Get project by slug
  getBySlug: publicProcedure.input(z.object({ slug: z.string() })).query(async ({ ctx, input }) => {
    const { projectManagementService } = ctx.appContext.services;
    const project = await projectManagementService.findBySlug(input.slug);
    if (!project) {
      throw new ApplicationError('NOT_FOUND', `Project not found: ${input.slug}`);
    }
    return toPublicProject(project);
  }),

  // List local + remote branches for a project
  listBranches: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { projectManagementService } = ctx.appContext.services;
      const project = await projectManagementService.findById(input.projectId);
      if (!project) {
        throw new Error(`Project not found: ${input.projectId}`);
      }

      const localMap = await getBranchMap(project.repoPath, 'refs/heads');
      const remoteMap = await getBranchMap(project.repoPath, 'refs/remotes/origin');

      const remoteEntries = buildRemoteEntries(localMap, remoteMap);

      const localBranches = Array.from(localMap.keys()).map((branch) => ({
        name: branch,
        displayName: branch,
        refType: 'local' as const,
      }));

      const branches = [...localBranches, ...remoteEntries].sort((a, b) =>
        a.displayName.localeCompare(b.displayName)
      );

      return { branches };
    }),

  // List all files recursively in the project repo (for autocomplete)
  listAllFiles: publicProcedure
    .input(
      z.object({
        projectId: z.string(),
        query: z.string().optional(),
        limit: z.number().min(1).max(100).default(50),
      })
    )
    .query(async ({ ctx, input, signal }) => {
      const { projectManagementService } = ctx.appContext.services;
      const project = await projectManagementService.findById(input.projectId);
      if (!project) {
        throw new Error(`Project not found: ${input.projectId}`);
      }

      const files = await searchFilesRecursive(project.repoPath, {
        query: input.query,
        limit: input.limit,
        signal,
      });

      return { files };
    }),

  // List slash commands available for a project (for autocomplete in new workspace form)
  listSlashCommands: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { projectManagementService } = ctx.appContext.services;
      const project = await projectManagementService.findById(input.projectId);
      if (!project) {
        throw new Error(`Project not found: ${input.projectId}`);
      }
      // Match session loading: project commands take precedence over global commands.
      const dirs = [
        { dir: join(project.repoPath, '.claude', 'commands'), containmentRoot: project.repoPath },
        { dir: join(homedir(), '.claude', 'commands') },
      ];
      return { commands: scanSlashCommandDirs(dirs) };
    }),

  // Create a new project (only repoPath required - name/slug/worktree derived)
  create: trustedLocalProcedure
    .input(
      z.object({
        repoPath: z.string().trim().min(1, 'Repository path is required'),
        // Startup script configuration (optional at creation time)
        startupScriptCommand: z.string().optional(),
        startupScriptPath: z.string().optional(),
        startupScriptTimeout: z.number().min(1).max(3600).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { configService, projectManagementService } = ctx.appContext.services;
      const { startupScriptCommand, startupScriptPath, startupScriptTimeout } = input;

      // Validate only one of command or path is set
      if (startupScriptCommand && startupScriptPath) {
        throw new Error('Cannot specify both startupScriptCommand and startupScriptPath');
      }

      // Validate repo path
      const repoValidation = await projectManagementService.validateRepoPath(input.repoPath);
      if (!repoValidation.valid) {
        throw new Error(`Invalid repository path: ${repoValidation.error}`);
      }

      const project = await projectManagementService.create(
        {
          repoPath: input.repoPath,
          startupScriptCommand,
          startupScriptPath,
          startupScriptTimeout,
        },
        {
          worktreeBaseDir: configService.getWorktreeBaseDir(),
        }
      );
      return toPublicProject(project);
    }),

  // Create a brand-new repository from a name, then the project (optionally with a GitHub remote)
  createNew: trustedLocalProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, 'Project name is required').max(100),
        // Absent: the default directory from Settings.
        parentDir: z.string().trim().min(1).optional(),
        startupScriptCommand: z.string().optional(),
        startupScriptPath: z.string().optional(),
        startupScriptTimeout: z.number().min(1).max(3600).optional(),
        // Absent: do not create a GitHub repository. Personal account only.
        github: z
          .object({ visibility: z.enum(['private', 'public']).default('private') })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.startupScriptCommand && input.startupScriptPath) {
        throw new Error('Cannot specify both startupScriptCommand and startupScriptPath');
      }
      const result = await ctx.appContext.services.newProject.create(input);
      return result.status === 'created'
        ? { ...result, project: toPublicProject(result.project) }
        : result;
    }),

  // Where a new project would go, with no writes (for the form's preview)
  suggestNewLocation: publicProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        parentDir: z.string().trim().min(1).optional(),
      })
    )
    .query(({ ctx, input }) => ctx.appContext.services.newProject.describe(input)),

  // Whether the GitHub repository name for a new project is free on the signed-in account
  checkGithubRepoName: publicProcedure
    .input(z.object({ name: z.string().trim().min(1).max(100) }))
    .query(({ ctx, input }) => ctx.appContext.services.newProject.checkGithubName(input.name)),

  // Create a GitHub repository for an existing project that has none, and record it
  publishToGithub: trustedLocalProcedure
    .input(
      z.object({
        projectId: z.string(),
        visibility: z.enum(['private', 'public']).default('private'),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { project, url } = await ctx.appContext.services.newProject.publishToGithub(input);
      return { project: toPublicProject(project), url };
    }),

  // Update a project
  update: trustedLocalProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        repoPath: z.string().min(1).optional(),
        defaultBranch: z.string().optional(),
        githubOwner: z.string().optional(),
        githubRepo: z.string().optional(),
        // Startup script configuration
        startupScriptCommand: z.string().nullable().optional(),
        startupScriptPath: z.string().nullable().optional(),
        startupScriptTimeout: z.number().min(1).max(3600).optional(),
        // Issue provider configuration
        issueProvider: z.enum([IssueProvider.GITHUB, IssueProvider.LINEAR]).optional(),
        issueTrackerConfig: IssueTrackerConfigSchema.nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const project = await ctx.appContext.services.updateProjectSettings(input);
      return toPublicProject(project);
    }),

  // Archive a project (soft delete)
  archive: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    const project = await ctx.appContext.services.projectManagementService.archive(input.id);
    return toPublicProject(project);
  }),

  // Validate repo path
  validateRepoPath: publicProcedure
    .input(z.object({ repoPath: z.string() }))
    .query(({ ctx, input }) => {
      return ctx.appContext.services.projectManagementService.validateRepoPath(input.repoPath);
    }),

  // Check if factory-factory.json exists in the repository
  checkFactoryConfig: publicProcedure
    .input(z.object({ repoPath: z.string() }))
    .query(async ({ ctx, input }) => {
      const config = await ctx.appContext.services.factoryConfigService.readConfig(input.repoPath);
      return { exists: config !== null };
    }),

  // Save factory-factory.json to the project repo and its existing worktrees
  saveFactoryConfig: trustedLocalProcedure
    .input(
      z.object({
        projectId: z.string(),
        config: FactoryConfigSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.appContext.services.runScriptConfigPersistenceService.saveProjectFactoryConfig(
        input.projectId,
        input.config
      );
      return { success: true };
    }),

  // Check if GitHub CLI is authenticated
  checkGithubAuth: publicProcedure.query(({ ctx }) => {
    return ctx.appContext.services.checkGithubAuth();
  }),

  // Clone a GitHub repo and create a project
  createFromGithub: trustedLocalProcedure
    .input(
      z.object({
        githubUrl: z
          .string()
          .min(1, 'GitHub URL is required')
          .refine(
            (url) => parseGithubUrl(url) !== null,
            'Invalid GitHub URL. Use HTTPS (https://github.com/owner/repo) or SSH (git@github.com:owner/repo) format'
          ),
        startupScriptCommand: z.string().optional(),
        startupScriptPath: z.string().optional(),
        startupScriptTimeout: z.number().min(1).max(3600).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { configService, gitCloneService, projectManagementService } = ctx.appContext.services;
      const { startupScriptCommand, startupScriptPath, startupScriptTimeout } = input;

      if (startupScriptCommand && startupScriptPath) {
        throw new Error('Cannot specify both startupScriptCommand and startupScriptPath');
      }

      // Parse the GitHub URL (already validated by Zod)
      const parsed = parseGithubUrl(input.githubUrl);
      if (!parsed) {
        // Should never happen due to Zod validation, but keeping for type safety
        throw new Error(
          'Invalid GitHub URL. Use HTTPS (https://github.com/owner/repo) or SSH (git@github.com:owner/repo) format'
        );
      }

      // Resolve the clone destination and reuse the scan's existing-clone status.
      const reposDir = configService.getReposDir();
      const { path: clonePath, status: existingStatus } = await gitCloneService.getClonePath(
        reposDir,
        parsed.owner,
        parsed.repo
      );

      const location = projectManagementService.checkProjectLocation(clonePath);
      if (!location.valid) {
        throw new Error(`Invalid repository path: ${location.error}`);
      }

      if (existingStatus === 'not_repo') {
        throw new Error(`Directory already exists at ${clonePath} but is not a git repository`);
      }

      if (existingStatus === 'not_exists') {
        // Clone the repo (git clone handles both HTTPS and SSH URLs)
        const cloneResult = await gitCloneService.clone(input.githubUrl, clonePath);
        if (!cloneResult.success) {
          throw new Error(`Failed to clone repository: ${cloneResult.error}`);
        }
      }

      // Now create the project using the cloned path (same as local path flow)
      const repoValidation = await projectManagementService.validateRepoPath(clonePath);
      if (!repoValidation.valid) {
        throw new Error(`Invalid repository after clone: ${repoValidation.error}`);
      }

      const project = await projectManagementService.create(
        {
          repoPath: clonePath,
          startupScriptCommand,
          startupScriptPath,
          startupScriptTimeout,
        },
        {
          worktreeBaseDir: configService.getWorktreeBaseDir(),
        }
      );
      return toPublicProject(project);
    }),
});
