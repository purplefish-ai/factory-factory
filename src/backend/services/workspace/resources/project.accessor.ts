import { prisma } from '@/backend/db';
import type { IssueProvider } from '@/shared/core/enums';
import type { IssueTrackerConfig } from '@/shared/schemas/issue-tracker-config.schema';
import { Prisma, type Project, ProjectKind } from '@prisma-gen/client';

interface CreateProjectInput {
  repoPath: string;
  defaultBranch: string;
  githubOwner: string | null;
  githubRepo: string | null;
  startupScriptCommand: string | null;
  startupScriptPath: string | null;
  startupScriptTimeout: number;
  /** Absent means a repository project. */
  kind?: ProjectKind;
}

interface ProjectIdentity {
  name: string;
  slug: string;
  worktreeBasePath: string;
}

interface UpdateProjectInput {
  name?: string;
  repoPath?: string;
  defaultBranch?: string;
  githubOwner?: string;
  githubRepo?: string;
  isArchived?: boolean;
  // Startup script configuration
  startupScriptCommand?: string | null;
  startupScriptPath?: string | null;
  startupScriptTimeout?: number;
  // Issue provider configuration
  issueProvider?: IssueProvider;
  issueTrackerConfig?: IssueTrackerConfig | null;
}

interface ListProjectsFilters {
  isArchived?: boolean;
  limit?: number;
  offset?: number;
}

function projectUpdateData({ issueTrackerConfig, ...rest }: UpdateProjectInput) {
  return {
    ...rest,
    ...(issueTrackerConfig !== undefined && {
      issueTrackerConfig: issueTrackerConfig === null ? Prisma.JsonNull : issueTrackerConfig,
    }),
  };
}

class ProjectAccessor {
  /** Keep candidate allocation and uniqueness handling beside the insert. */
  async create(
    data: CreateProjectInput,
    allocateIdentity: (attempt: number) => ProjectIdentity
  ): Promise<Project> {
    for (let attempt = 1; attempt <= 100; attempt++) {
      const identity = allocateIdentity(attempt);
      try {
        return await prisma.project.create({ data: { ...data, ...identity } });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('Unique constraint') &&
          error.message.includes('slug')
        ) {
          continue;
        }
        throw error;
      }
    }
    throw new Error('Unable to create project: too many projects with similar names');
  }

  /** The project row alone; `project.getById` serves it to clients and several polls read it. */
  findById(id: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { id } });
  }

  findBySlug(slug: string): Promise<Project | null> {
    return prisma.project.findUnique({ where: { slug } });
  }

  /** The built-in Chief of Staff project; the oldest one if a race ever made two. */
  findChiefOfStaff(): Promise<Project | null> {
    return prisma.project.findFirst({
      where: { kind: ProjectKind.CHIEF_OF_STAFF },
      orderBy: { createdAt: 'asc' },
    });
  }

  update(id: string, data: UpdateProjectInput): Promise<Project> {
    return prisma.project.update({ where: { id }, data: projectUpdateData(data) });
  }

  /** Match both observed nullable fields in the write itself, returning its raw row. */
  async updateIfStartupUnchanged(
    id: string,
    expected: Pick<Project, 'startupScriptCommand' | 'startupScriptPath'>,
    data: UpdateProjectInput
  ): Promise<Project | null> {
    const [written] = await prisma.project.updateManyAndReturn({
      where: {
        id,
        startupScriptCommand: expected.startupScriptCommand,
        startupScriptPath: expected.startupScriptPath,
      },
      data: projectUpdateData(data),
    });
    return written ?? null;
  }

  list(filters?: ListProjectsFilters) {
    const where: Prisma.ProjectWhereInput = {};

    if (filters?.isArchived !== undefined) {
      where.isArchived = filters.isArchived;
    }

    return prisma.project.findMany({
      where,
      take: filters?.limit,
      skip: filters?.offset,
      orderBy: { updatedAt: 'desc' },
      include: {
        _count: {
          select: {
            workspaces: {
              where: { status: { notIn: ['ARCHIVING', 'ARCHIVED'] } },
            },
          },
        },
      },
    });
  }

  /** Every project's configured worktree base, archived projects included. */
  async listWorktreeBasePaths(): Promise<string[]> {
    const projects = await prisma.project.findMany({ select: { worktreeBasePath: true } });
    return projects.map((project) => project.worktreeBasePath);
  }

  /** Every project's repository and worktree base, archived projects included. */
  listWorktreeLocations(): Promise<
    Array<{ id: string; repoPath: string; worktreeBasePath: string }>
  > {
    return prisma.project.findMany({
      select: { id: true, repoPath: true, worktreeBasePath: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  archive(id: string): Promise<Project> {
    return prisma.project.update({
      where: { id },
      data: { isArchived: true },
    });
  }
}

export const projectAccessor = new ProjectAccessor();
