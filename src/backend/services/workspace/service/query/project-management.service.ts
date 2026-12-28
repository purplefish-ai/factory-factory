import path from 'node:path';
import { ApplicationError } from '@/backend/lib/application-error';
import { configService } from '@/backend/services/config.service';
import { projectAccessor } from '@/backend/services/workspace/resources/project.accessor';
import { slugFromName } from '@/backend/services/workspace/service/worktree/project-naming';
import {
  inspectProjectRepository,
  validateRepositoryPath,
} from '@/backend/services/workspace/service/worktree/project-repository-inspector';
import {
  checkProjectLocation,
  type ProjectLocation,
} from '@/backend/services/workspace/service/worktree/project-root';
import { type IssueProvider, ProjectKind } from '@/shared/core/enums';
import type { IssueTrackerConfig } from '@/shared/schemas/issue-tracker-config.schema';
import type { Project } from '@prisma-gen/client';

interface ProjectCreationContext {
  worktreeBaseDir: string;
}

class ProjectManagementService {
  list(filters?: { isArchived?: boolean; limit?: number; offset?: number }) {
    return projectAccessor.list(filters);
  }

  findById(id: string) {
    return projectAccessor.findById(id);
  }

  findBySlug(slug: string) {
    return projectAccessor.findBySlug(slug);
  }

  findChiefOfStaff() {
    return projectAccessor.findChiefOfStaff();
  }

  /**
   * Rejects a path outside `FF_PROJECT_ROOT` when it is set, and gives its real
   * path; checked before cloning too. Unset, every path is valid as given.
   */
  checkProjectLocation(repoPath: string): ProjectLocation {
    return checkProjectLocation(repoPath, configService.getProjectRoot());
  }

  validateRepoPath(repoPath: string): Promise<{ valid: boolean; error?: string }> {
    const location = this.checkProjectLocation(repoPath);
    return location.valid ? validateRepositoryPath(location.path) : Promise.resolve(location);
  }

  /** The path to store: the checked real path under `FF_PROJECT_ROOT`, else as given. */
  private storedRepoPath(repoPath: string): string {
    const location = this.checkProjectLocation(repoPath);
    if (!location.valid) {
      throw new Error(`Invalid repository path: ${location.error}`);
    }
    return location.path;
  }

  private withStoredRepoPath<T extends { repoPath?: string }>(data: T): T {
    return data.repoPath === undefined
      ? data
      : { ...data, repoPath: this.storedRepoPath(data.repoPath) };
  }

  async create(
    data: {
      repoPath: string;
      startupScriptCommand?: string;
      startupScriptPath?: string;
      startupScriptTimeout?: number;
      /** Absent means a repository project. */
      kind?: ProjectKind;
    },
    context: ProjectCreationContext
  ): Promise<Project> {
    const repoPath = this.storedRepoPath(data.repoPath);
    const basename = path.basename(repoPath);
    const name = basename.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const baseSlug = slugFromName(basename);
    if (!baseSlug) {
      throw new Error(
        `Unable to create project: repo path "${repoPath}" does not produce a valid slug`
      );
    }

    const metadata = await inspectProjectRepository(repoPath);
    return projectAccessor.create(
      {
        repoPath,
        ...metadata,
        startupScriptCommand: data.startupScriptCommand ?? null,
        startupScriptPath: data.startupScriptPath ?? null,
        startupScriptTimeout: data.startupScriptTimeout ?? 300,
        ...(data.kind ? { kind: data.kind } : {}),
      },
      (attempt) => {
        // Allocate all slug-dependent fields together for every insertion retry.
        const slug = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`;
        return {
          name: attempt === 1 ? name : `${name} ${attempt}`,
          slug,
          worktreeBasePath: path.join(context.worktreeBaseDir, slug),
        };
      }
    );
  }

  async update(
    id: string,
    data: {
      name?: string;
      repoPath?: string;
      defaultBranch?: string;
      githubOwner?: string;
      githubRepo?: string;
      isArchived?: boolean;
      startupScriptCommand?: string | null;
      startupScriptPath?: string | null;
      startupScriptTimeout?: number;
      issueProvider?: IssueProvider;
      issueTrackerConfig?: IssueTrackerConfig | null;
    }
  ): Promise<Project> {
    await this.assertBuiltInProjectChange(id, data);
    return await projectAccessor.update(id, this.withStoredRepoPath(data));
  }

  async updateIfStartupUnchanged(
    id: string,
    expected: Pick<Project, 'startupScriptCommand' | 'startupScriptPath'>,
    data: Parameters<ProjectManagementService['update']>[1]
  ): Promise<Project | null> {
    await this.assertBuiltInProjectChange(id, data);
    return await projectAccessor.updateIfStartupUnchanged(
      id,
      expected,
      this.withStoredRepoPath(data)
    );
  }

  async archive(id: string): Promise<Project> {
    await this.assertBuiltInProjectChange(id, { isArchived: true });
    return projectAccessor.archive(id);
  }

  /**
   * The Chief of Staff project is created by the app and lives in app data:
   * it can't be archived and its repository can't be moved.
   */
  private async assertBuiltInProjectChange(
    id: string,
    data: { repoPath?: string; isArchived?: boolean }
  ): Promise<void> {
    if (data.repoPath === undefined && data.isArchived !== true) {
      return;
    }
    const project = await projectAccessor.findById(id);
    if (project?.kind !== ProjectKind.CHIEF_OF_STAFF) {
      return;
    }
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      data.isArchived === true
        ? 'The Chief of Staff project is built in and cannot be archived.'
        : 'The Chief of Staff project is built in and its repository cannot be moved.'
    );
  }
}

export const projectManagementService = new ProjectManagementService();
