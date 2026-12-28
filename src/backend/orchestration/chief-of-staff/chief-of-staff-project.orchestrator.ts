import { join } from 'node:path';
import { ApplicationError } from '@/backend/lib/application-error';
import type { CreatedRepository, NewRepositoryDestination } from '@/backend/services/workspace';
import { ProjectKind } from '@/shared/core/enums';
import type { Project } from '@prisma-gen/client';

/** Folder name of the Chief of Staff repository inside its parent directory. */
export const CHIEF_OF_STAFF_REPOSITORY_NAME = 'chief-of-staff';
export const CHIEF_OF_STAFF_PROJECT_NAME = 'Chief of Staff';

/**
 * The app data directory, unless `FF_PROJECT_ROOT` is set and the repository
 * would land outside it: then a `.factory-factory` folder in that root, so the
 * built-in project obeys the same restriction as every other project (and a
 * backup of it can be imported under the same root).
 */
export function chiefOfStaffRepositoryParent(
  config: { getBaseDir(): string; getProjectRoot(): string | null },
  checkProjectLocation: (path: string) => { valid: boolean }
): string {
  const root = config.getProjectRoot();
  const dataDir = config.getBaseDir();
  if (!root || checkProjectLocation(join(dataDir, CHIEF_OF_STAFF_REPOSITORY_NAME)).valid) {
    return dataDir;
  }
  return join(root, '.factory-factory');
}

/** Capabilities this flow needs from other capsules; no transport context. */
export interface ChiefOfStaffProjectPorts {
  findChiefOfStaff(): Promise<Project | null>;
  /**
   * Where the repository lives: the app data directory, or a `.factory-factory`
   * folder in `FF_PROJECT_ROOT` when the data directory lies outside that root.
   */
  repositoryParentDir(): string;
  inspectDestination(parentDir: string, name: string): Promise<NewRepositoryDestination>;
  createRepository(parentDir: string, name: string): Promise<CreatedRepository>;
  createProject(input: { repoPath: string; kind: ProjectKind }): Promise<Project>;
  renameProject(id: string, name: string): Promise<Project>;
}

/**
 * Makes sure the built-in Chief of Staff project exists, creating its private
 * repository on first run. The folder belongs to the app, so a Git repository
 * already there is adopted as it is: one left by an attempt that failed before
 * the project row was written, or the previous repository after the database
 * was reset, notes on `main` included. A folder with other content and no
 * repository is refused, never written into. An adopted repository is never
 * removed on failure; only one this call created is.
 */
export async function ensureChiefOfStaffProject(ports: ChiefOfStaffProjectPorts): Promise<Project> {
  const existing = await ports.findChiefOfStaff();
  if (existing) {
    return existing;
  }

  const parentDir = ports.repositoryParentDir();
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
