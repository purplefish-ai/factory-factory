import { homedir } from 'node:os';
import path from 'node:path';
import { ApplicationError } from '@/backend/lib/application-error';
import type {
  CreatedRepository,
  NewRepositoryDestination,
  projectManagementService,
  slugFromName,
} from '@/backend/services/workspace';
import { parseGithubUrl } from '@/shared/github-url';
import type { Project } from '@prisma-gen/client';

export type GithubVisibility = 'private' | 'public';
type GithubAvailability = 'available' | 'taken' | 'unknown';

export type GithubOutcome =
  | { status: 'skipped' }
  | { status: 'created'; url: string | null }
  | { status: 'failed'; reason: string };

export type NewProjectResult =
  | {
      status: 'created';
      project: Project;
      github: GithubOutcome;
      usedFallbackIdentity: boolean;
    }
  | {
      /**
       * Registration failed after the GitHub repository was created. The local
       * folder is removed; the remote is kept, and the client tells the user.
       */
      status: 'registration_failed';
      error: string;
      orphanedGithubRepository: { url: string | null };
    };

/** Capabilities this flow needs from other capsules; no transport context. */
export interface NewProjectPorts {
  /** The saved Settings value, or null for the built-in default. */
  getSavedDirectory(): Promise<string | null>;
  builtInDirectory(): string;
  reposDir(): string;
  /** The real path a path resolves to, links followed; null when it cannot be placed. */
  realPath(target: string): string | null;
  homeDir?(): string;
  checkProjectLocation: typeof projectManagementService.checkProjectLocation;
  inspectDestination(parentDir: string, name: string): Promise<NewRepositoryDestination>;
  createRepository(parentDir: string, name: string): Promise<CreatedRepository>;
  createProject(input: {
    repoPath: string;
    startupScriptCommand?: string;
    startupScriptPath?: string;
    startupScriptTimeout?: number;
  }): Promise<Project>;
  findProject(id: string): Promise<Project | null>;
  updateProject(id: string, data: { githubOwner: string; githubRepo: string }): Promise<Project>;
  /** Pushes the first branch to an empty `origin` (see `pushFirstBranch`). */
  pushFirstBranch(repoPath: string, expected: { owner: string; repo: string }): Promise<void>;
  slugFromName: typeof slugFromName;
  github: {
    authenticatedUser(): Promise<string | null>;
    checkAvailability(owner: string, name: string): Promise<GithubAvailability>;
    createRepository(input: {
      repoPath: string;
      name: string;
      visibility: GithubVisibility;
    }): Promise<{ url: string | null }>;
  };
}

function expandHome(value: string, home: string): string {
  return value === '~' || value.startsWith('~/') ? path.join(home, value.slice(1)) : value;
}

/**
 * Cloned repositories live at `<reposDir>/<owner>/<repo>` and the clone code
 * treats any directory it finds there as an existing clone, so a new project
 * placed in or beside that tree could swallow a later clone. Checked for the
 * saved default when it is stored and again whenever a project is created, since
 * the setting can predate a changed `REPOS_DIR` or come from another machine's
 * backup.
 */
function assertOutsideReposDir(
  directory: string,
  ports: Pick<NewProjectPorts, 'reposDir' | 'realPath'>
): void {
  // Both spellings: as written, and with symbolic links followed, so a link cannot
  // carry a new project into the clone folder.
  const reposDir = path.resolve(ports.reposDir());
  const pairs: Array<[string, string]> = [[reposDir, directory]];
  const realRepos = ports.realPath(reposDir);
  const realDirectory = ports.realPath(directory);
  if (realRepos !== null && realDirectory !== null) {
    pairs.push([realRepos, realDirectory]);
  }
  for (const [repos, candidate] of pairs) {
    const fromRepos = path.relative(repos, candidate);
    // Compare whole segments: a folder named `..x` is inside, `..` is outside.
    const outside = path.isAbsolute(fromRepos) || fromRepos.split(path.sep)[0] === '..';
    if (!outside) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Choose a folder outside the one used for cloned repositories.'
      );
    }
  }
}

/**
 * The absolute directory to store as the default for new projects, or an
 * `ApplicationError`. It need not exist yet; it is created on first use.
 */
export function normalizeNewProjectDirectory(
  value: string,
  ports: Pick<NewProjectPorts, 'reposDir' | 'realPath' | 'checkProjectLocation' | 'homeDir'>
): string {
  const expanded = expandHome(value.trim(), ports.homeDir?.() ?? homedir());
  if (!path.isAbsolute(expanded)) {
    throw new ApplicationError('INVALID_INPUT', 'Enter an absolute path, such as ~/code.');
  }
  const directory = path.resolve(expanded);
  assertOutsideReposDir(directory, ports);

  // A project goes inside this folder, so test a child of it: the project root
  // itself is not a valid project location, but it is a valid parent.
  const location = ports.checkProjectLocation(path.join(directory, 'project'));
  if (!location.valid) {
    throw new ApplicationError('INVALID_INPUT', location.error);
  }
  return directory;
}

/** The parent directory a new project goes into: an explicit one, the saved one, or the built-in one. */
async function resolveParentDirectory(
  explicit: string | undefined,
  ports: NewProjectPorts
): Promise<string> {
  const home = ports.homeDir?.() ?? homedir();
  const chosen = explicit ?? (await ports.getSavedDirectory()) ?? ports.builtInDirectory();
  const expanded = expandHome(chosen.trim(), home);
  if (!path.isAbsolute(expanded)) {
    throw new ApplicationError('INVALID_INPUT', 'The folder for new projects must be absolute.');
  }
  const directory = path.resolve(expanded);
  assertOutsideReposDir(directory, ports);
  return directory;
}

export type NewProjectPreview = NewRepositoryDestination & {
  parentDirectory: string;
  /** The destination is usable: absent, or an empty folder that is not a repository. */
  available: boolean;
};

/** Where `name` would go, with no writes, for the form's preview. */
export async function describeNewProject(
  input: { name: string; parentDir?: string },
  ports: NewProjectPorts
): Promise<NewProjectPreview> {
  const parentDirectory = await resolveParentDirectory(input.parentDir, ports);
  const destination = await ports.inspectDestination(parentDirectory, input.name);
  // The folder itself, not only its parent: a name equal to the clone folder's own
  // name would otherwise place a project at the clone folder.
  assertOutsideReposDir(destination.path, ports);
  return {
    ...destination,
    parentDirectory,
    available: destination.isEmpty && !destination.isGitRepository,
  };
}

/** Whether the GitHub repository name for `name` is free on the signed-in account. */
export async function checkNewProjectGithubName(
  name: string,
  ports: NewProjectPorts
): Promise<{ owner: string | null; name: string; availability: GithubAvailability }> {
  const slug = ports.slugFromName(name);
  const owner = await ports.github.authenticatedUser();
  if (!(owner && slug)) {
    return { owner, name: slug, availability: 'unknown' };
  }
  return { owner, name: slug, availability: await ports.github.checkAvailability(owner, slug) };
}

async function publish(
  repository: CreatedRepository,
  slug: string,
  visibility: GithubVisibility,
  ports: NewProjectPorts
): Promise<GithubOutcome> {
  try {
    const { url } = await ports.github.createRepository({
      repoPath: repository.path,
      name: slug,
      visibility,
    });
    return { status: 'created', url };
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Creates the repository, optionally its GitHub remote, then the project.
 * The GitHub step runs after the first commit (a push needs one) and before
 * registration, so the repository inspection finds `origin` and records the
 * owner and name. A GitHub failure never blocks the project.
 */
export async function createNewProject(
  input: {
    name: string;
    parentDir?: string;
    startupScriptCommand?: string;
    startupScriptPath?: string;
    startupScriptTimeout?: number;
    github?: { visibility: GithubVisibility };
  },
  ports: NewProjectPorts
): Promise<NewProjectResult> {
  const parentDirectory = await resolveParentDirectory(input.parentDir, ports);
  const destination = await ports.inspectDestination(parentDirectory, input.name);
  assertOutsideReposDir(destination.path, ports);
  const repository = await ports.createRepository(parentDirectory, input.name);
  const github: GithubOutcome = input.github
    ? await publish(repository, ports.slugFromName(input.name), input.github.visibility, ports)
    : { status: 'skipped' };

  try {
    const project = await ports.createProject({
      repoPath: repository.path,
      startupScriptCommand: input.startupScriptCommand,
      startupScriptPath: input.startupScriptPath,
      startupScriptTimeout: input.startupScriptTimeout,
    });
    return {
      status: 'created',
      project,
      github,
      usedFallbackIdentity: repository.usedFallbackIdentity,
    };
  } catch (error) {
    await repository.discard();
    if (github.status !== 'created') {
      throw error;
    }
    return {
      status: 'registration_failed',
      error: error instanceof Error ? error.message : String(error),
      orphanedGithubRepository: { url: github.url },
    };
  }
}

/**
 * Creates a GitHub repository for a project that has none, then records its
 * owner and name on the project. This is the retry for a failed creation and
 * the path for a project that skipped the checkbox.
 */
export async function publishProjectToGithub(
  input: { projectId: string; visibility: GithubVisibility },
  ports: NewProjectPorts
): Promise<{ project: Project; url: string | null }> {
  const project = await ports.findProject(input.projectId);
  if (!project) {
    throw new ApplicationError('NOT_FOUND', `Project not found: ${input.projectId}`);
  }
  if (project.githubOwner && project.githubRepo) {
    // `gh repo create --push` can add `origin` and then fail to push. Finish that
    // push when the remote is still empty; anything else is a remote in use.
    const remote = `${project.githubOwner}/${project.githubRepo}`;
    try {
      await ports.pushFirstBranch(project.repoPath, {
        owner: project.githubOwner,
        repo: project.githubRepo,
      });
    } catch (error) {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        `This project already points at ${remote}. ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }
    return { project, url: `https://github.com/${remote}` };
  }
  const name = ports.slugFromName(path.basename(project.repoPath));
  if (!name) {
    throw new ApplicationError('INVALID_INPUT', 'This project has no usable repository name.');
  }
  const { url } = await ports.github.createRepository({
    repoPath: project.repoPath,
    name,
    visibility: input.visibility,
  });
  const parsed = url ? parseGithubUrl(url) : null;
  const owner = parsed?.owner ?? (await ports.github.authenticatedUser());
  if (!owner) {
    return { project, url };
  }
  const updated = await ports.updateProject(project.id, {
    githubOwner: owner,
    githubRepo: parsed?.repo ?? name,
  });
  return { project: updated, url };
}
