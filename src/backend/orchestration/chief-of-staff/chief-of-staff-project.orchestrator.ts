import { ApplicationError } from '@/backend/lib/application-error';
import type { CreatedRepository, NewRepositoryDestination } from '@/backend/services/workspace';
import { ProjectKind } from '@/shared/core/enums';
import type { Project } from '@prisma-gen/client';

/** Folder name of the Chief of Staff repository inside the app data directory. */
export const CHIEF_OF_STAFF_REPOSITORY_NAME = 'chief-of-staff';
export const CHIEF_OF_STAFF_PROJECT_NAME = 'Chief of Staff';

/** Capabilities this flow needs from other capsules; no transport context. */
export interface ChiefOfStaffProjectPorts {
  findChiefOfStaff(): Promise<Project | null>;
  /** The app data directory, where the repository lives. */
  dataDir(): string;
  inspectDestination(parentDir: string, name: string): Promise<NewRepositoryDestination>;
  createRepository(parentDir: string, name: string): Promise<CreatedRepository>;
  createProject(input: { repoPath: string; kind: ProjectKind }): Promise<Project>;
  renameProject(id: string, name: string): Promise<Project>;
}

/**
 * Makes sure the built-in Chief of Staff project exists, creating its private
 * repository in the app data directory on first run. A repository left there
 * by an earlier attempt that failed before the project row was written is
 * adopted; any other content in that folder is refused, never overwritten.
 */
export async function ensureChiefOfStaffProject(ports: ChiefOfStaffProjectPorts): Promise<Project> {
  const existing = await ports.findChiefOfStaff();
  if (existing) {
    return existing;
  }

  const parentDir = ports.dataDir();
  const destination = await ports.inspectDestination(parentDir, CHIEF_OF_STAFF_REPOSITORY_NAME);
  let repoPath: string;
  let discard: (() => Promise<void>) | undefined;
  if (destination.isGitRepository) {
    repoPath = destination.path;
  } else if (destination.exists && !destination.isEmpty) {
    throw new ApplicationError(
      'CONFLICT',
      `${destination.path} already has files and is not a git repository; the Chief of Staff project was not created.`
    );
  } else {
    const created = await ports.createRepository(parentDir, CHIEF_OF_STAFF_REPOSITORY_NAME);
    repoPath = created.path;
    discard = () => created.discard();
  }

  let project: Project;
  try {
    project = await ports.createProject({ repoPath, kind: ProjectKind.CHIEF_OF_STAFF });
  } catch (error) {
    await discard?.();
    throw error;
  }
  return project.name === CHIEF_OF_STAFF_PROJECT_NAME
    ? project
    : ports.renameProject(project.id, CHIEF_OF_STAFF_PROJECT_NAME);
}
