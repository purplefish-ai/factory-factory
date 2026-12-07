import { describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import { slugFromName } from '@/backend/services/workspace';
import {
  checkNewProjectGithubName,
  createNewProject,
  describeNewProject,
  type NewProjectPorts,
  normalizeNewProjectDirectory,
  publishProjectToGithub,
} from './new-project.orchestrator';

function createPorts(overrides: Partial<NewProjectPorts> = {}) {
  const discard = vi.fn().mockResolvedValue(undefined);
  const ports = {
    getSavedDirectory: vi.fn().mockResolvedValue(null),
    builtInDirectory: vi.fn(() => '/data/projects'),
    reposDir: vi.fn(() => '/data/repos'),
    realPath: vi.fn((target: string) => target),
    pushFirstBranch: vi.fn().mockResolvedValue(undefined),
    homeDir: () => '/home/ada',
    checkProjectLocation: vi.fn((target: string) => ({ valid: true as const, path: target })),
    inspectDestination: vi.fn(async (parent: string, name: string) => ({
      path: `${parent}/${slugFromName(name)}`,
      dirName: slugFromName(name),
      slug: slugFromName(name),
      exists: false,
      isEmpty: true,
      isGitRepository: false,
    })),
    createRepository: vi.fn(async (parent: string, name: string) => ({
      path: `${parent}/${slugFromName(name)}`,
      usedFallbackIdentity: false,
      discard,
    })),
    createProject: vi.fn(async (input: { repoPath: string }) => ({ id: 'p1', ...input })),
    findProject: vi.fn(),
    updateProject: vi.fn(),
    slugFromName,
    github: {
      authenticatedUser: vi.fn().mockResolvedValue('octocat'),
      checkAvailability: vi.fn().mockResolvedValue('available'),
      createRepository: vi.fn().mockResolvedValue({ url: 'https://github.com/octocat/my-app' }),
    },
    ...overrides,
  } as unknown as NewProjectPorts;
  return { ports, discard };
}

describe('createNewProject', () => {
  it('uses the built-in directory when none is saved, and skips GitHub when not asked', async () => {
    const { ports } = createPorts();

    const result = await createNewProject({ name: 'My App' }, ports);

    expect(ports.createRepository).toHaveBeenCalledWith('/data/projects', 'My App');
    expect(ports.github.createRepository).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'created', github: { status: 'skipped' } });
  });

  it('prefers the saved directory, expanding ~, and an explicit parent over both', async () => {
    const saved = createPorts({ getSavedDirectory: vi.fn().mockResolvedValue('~/code') });
    await createNewProject({ name: 'a' }, saved.ports);
    expect(saved.ports.createRepository).toHaveBeenCalledWith('/home/ada/code', 'a');

    await createNewProject({ name: 'a', parentDir: '/elsewhere' }, saved.ports);
    expect(saved.ports.createRepository).toHaveBeenLastCalledWith('/elsewhere', 'a');
  });

  it('publishes before registering so the project sees origin, with the chosen visibility', async () => {
    const { ports } = createPorts();
    const order: string[] = [];
    vi.mocked(ports.github.createRepository).mockImplementation(async () => {
      order.push('github');
      return { url: 'https://github.com/octocat/my-app' };
    });
    vi.mocked(ports.createProject).mockImplementation(async (input) => {
      order.push('register');
      return { id: 'p1', ...input } as never;
    });

    const result = await createNewProject(
      { name: 'My App', github: { visibility: 'public' } },
      ports
    );

    expect(order).toEqual(['github', 'register']);
    expect(ports.github.createRepository).toHaveBeenCalledWith({
      repoPath: '/data/projects/my-app',
      name: 'my-app',
      visibility: 'public',
    });
    expect(result).toMatchObject({
      status: 'created',
      github: { status: 'created', url: 'https://github.com/octocat/my-app' },
    });
  });

  it('still creates the project when GitHub fails, and reports why', async () => {
    const { ports, discard } = createPorts();
    vi.mocked(ports.github.createRepository).mockRejectedValue(new Error('Name already exists'));

    const result = await createNewProject(
      { name: 'My App', github: { visibility: 'private' } },
      ports
    );

    expect(result).toMatchObject({
      status: 'created',
      github: { status: 'failed', reason: 'Name already exists' },
    });
    expect(discard).not.toHaveBeenCalled();
  });

  it('removes the local folder and throws when registration fails and no remote exists', async () => {
    const { ports, discard } = createPorts();
    vi.mocked(ports.createProject).mockRejectedValue(new Error('slug collision'));

    await expect(createNewProject({ name: 'My App' }, ports)).rejects.toThrow('slug collision');
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('keeps the GitHub repository and reports it when registration fails after it was created', async () => {
    const { ports, discard } = createPorts();
    vi.mocked(ports.createProject).mockRejectedValue(new Error('slug collision'));

    const result = await createNewProject(
      { name: 'My App', github: { visibility: 'private' } },
      ports
    );

    expect(result).toEqual({
      status: 'registration_failed',
      error: 'slug collision',
      orphanedGithubRepository: { url: 'https://github.com/octocat/my-app' },
    });
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('does not touch GitHub or register when the repository cannot be created', async () => {
    const { ports } = createPorts({
      createRepository: vi.fn().mockRejectedValue(new ApplicationError('CONFLICT', 'has files')),
    });

    await expect(
      createNewProject({ name: 'x', github: { visibility: 'private' } }, ports)
    ).rejects.toThrow('has files');
    expect(ports.github.createRepository).not.toHaveBeenCalled();
    expect(ports.createProject).not.toHaveBeenCalled();
  });

  it('passes startup script settings through', async () => {
    const { ports } = createPorts();

    await createNewProject(
      { name: 'x', startupScriptCommand: 'pnpm i', startupScriptTimeout: 60 },
      ports
    );

    expect(ports.createProject).toHaveBeenCalledWith({
      repoPath: '/data/projects/x',
      startupScriptCommand: 'pnpm i',
      startupScriptPath: undefined,
      startupScriptTimeout: 60,
    });
  });
});

describe('the clone folder rule at creation time', () => {
  it.each([
    ['an explicit parent that is the clone folder', { parentDir: '/data/repos' }],
    ['an explicit parent inside the clone folder', { parentDir: '/data/repos/octocat' }],
  ])('rejects %s', async (_label, extra) => {
    const { ports } = createPorts();

    await expect(createNewProject({ name: 'x', ...extra }, ports)).rejects.toThrow(
      'outside the one used for cloned repositories'
    );
    await expect(describeNewProject({ name: 'x', ...extra }, ports)).rejects.toThrow(
      'cloned repositories'
    );
    expect(ports.createRepository).not.toHaveBeenCalled();
  });

  it('rejects a saved directory that is now inside the clone folder, such as one restored from a backup', async () => {
    const { ports } = createPorts({
      getSavedDirectory: vi.fn().mockResolvedValue('/data/repos/old'),
    });

    await expect(createNewProject({ name: 'x' }, ports)).rejects.toThrow('cloned repositories');
    expect(ports.createRepository).not.toHaveBeenCalled();
  });

  it('compares whole path segments, so a sibling such as repos-extra is fine', async () => {
    const { ports } = createPorts();

    await createNewProject({ name: 'x', parentDir: '/data/repos-extra' }, ports);

    expect(ports.createRepository).toHaveBeenCalledWith('/data/repos-extra', 'x');
  });
});

describe('the clone folder rule against links and the final folder', () => {
  it('rejects a parent that is a symbolic link into the clone folder', async () => {
    const { ports } = createPorts({
      realPath: vi.fn((target: string) =>
        target === '/home/ada/shortcut' ? '/data/repos/octocat' : target
      ),
    });

    await expect(
      createNewProject({ name: 'x', parentDir: '/home/ada/shortcut' }, ports)
    ).rejects.toThrow('cloned repositories');
    expect(ports.createRepository).not.toHaveBeenCalled();
  });

  it('rejects a name that would put the project at the clone folder itself', async () => {
    const { ports } = createPorts();

    await expect(createNewProject({ name: 'repos', parentDir: '/data' }, ports)).rejects.toThrow(
      'cloned repositories'
    );
    await expect(describeNewProject({ name: 'repos', parentDir: '/data' }, ports)).rejects.toThrow(
      'cloned repositories'
    );
    expect(ports.createRepository).not.toHaveBeenCalled();
  });
});

describe('describeNewProject', () => {
  it('previews the destination and whether it can be used', async () => {
    const { ports } = createPorts({
      inspectDestination: vi.fn().mockResolvedValue({
        path: '/data/projects/busy',
        dirName: 'busy',
        slug: 'busy',
        exists: true,
        isEmpty: false,
        isGitRepository: false,
      }),
    });

    await expect(describeNewProject({ name: 'busy' }, ports)).resolves.toMatchObject({
      parentDirectory: '/data/projects',
      available: false,
    });
  });
});

describe('checkNewProjectGithubName', () => {
  it('asks GitHub about the signed-in user and the slug', async () => {
    const { ports } = createPorts();
    vi.mocked(ports.github.checkAvailability).mockResolvedValue('taken');

    await expect(checkNewProjectGithubName('My App', ports)).resolves.toEqual({
      owner: 'octocat',
      name: 'my-app',
      availability: 'taken',
    });
    expect(ports.github.checkAvailability).toHaveBeenCalledWith('octocat', 'my-app');
  });

  it('is unknown without a signed-in user', async () => {
    const { ports } = createPorts();
    vi.mocked(ports.github.authenticatedUser).mockResolvedValue(null);

    await expect(checkNewProjectGithubName('My App', ports)).resolves.toMatchObject({
      availability: 'unknown',
    });
    expect(ports.github.checkAvailability).not.toHaveBeenCalled();
  });
});

describe('publishProjectToGithub', () => {
  const project = {
    id: 'p1',
    repoPath: '/data/projects/my-app',
    githubOwner: null,
    githubRepo: null,
  };

  it('creates the repository and records its owner and name', async () => {
    const { ports } = createPorts();
    vi.mocked(ports.findProject).mockResolvedValue(project as never);
    vi.mocked(ports.updateProject).mockResolvedValue({
      ...project,
      githubOwner: 'octocat',
    } as never);

    const result = await publishProjectToGithub({ projectId: 'p1', visibility: 'private' }, ports);

    expect(ports.github.createRepository).toHaveBeenCalledWith({
      repoPath: '/data/projects/my-app',
      name: 'my-app',
      visibility: 'private',
    });
    expect(ports.updateProject).toHaveBeenCalledWith('p1', {
      githubOwner: 'octocat',
      githubRepo: 'my-app',
    });
    expect(result.url).toBe('https://github.com/octocat/my-app');
  });

  it('finishes a first push that failed after the repository was created', async () => {
    const { ports } = createPorts();
    const pointed = { ...project, githubOwner: 'octocat', githubRepo: 'my-app' };
    vi.mocked(ports.findProject).mockResolvedValue(pointed as never);

    const result = await publishProjectToGithub({ projectId: 'p1', visibility: 'private' }, ports);

    expect(ports.pushFirstBranch).toHaveBeenCalledWith('/data/projects/my-app', {
      owner: 'octocat',
      repo: 'my-app',
    });
    expect(ports.github.createRepository).not.toHaveBeenCalled();
    expect(result).toEqual({ project: pointed, url: 'https://github.com/octocat/my-app' });
  });

  it('refuses a remote that is already in use and says why', async () => {
    const { ports } = createPorts();
    vi.mocked(ports.findProject).mockResolvedValue({
      ...project,
      githubOwner: 'octocat',
      githubRepo: 'my-app',
    } as never);
    vi.mocked(ports.pushFirstBranch).mockRejectedValue(
      new Error('origin already has branches, so nothing was pushed.')
    );

    await expect(
      publishProjectToGithub({ projectId: 'p1', visibility: 'private' }, ports)
    ).rejects.toThrow(
      'This project already points at octocat/my-app. origin already has branches, so nothing was pushed.'
    );
    expect(ports.github.createRepository).not.toHaveBeenCalled();
  });

  it('rejects an unknown project', async () => {
    const { ports } = createPorts();
    vi.mocked(ports.findProject).mockResolvedValue(null);

    await expect(
      publishProjectToGithub({ projectId: 'nope', visibility: 'private' }, ports)
    ).rejects.toThrow('Project not found');
  });
});

describe('normalizeNewProjectDirectory', () => {
  const { ports } = createPorts();

  it('expands ~ and resolves to an absolute path', () => {
    expect(normalizeNewProjectDirectory('~/code/../work', ports)).toBe('/home/ada/work');
  });

  it('rejects a relative path', () => {
    expect(() => normalizeNewProjectDirectory('code', ports)).toThrow('absolute');
  });

  it('rejects the clone folder and anything inside it', () => {
    expect(() => normalizeNewProjectDirectory('/data/repos', ports)).toThrow('cloned repositories');
    expect(() => normalizeNewProjectDirectory('/data/repos/octocat', ports)).toThrow(
      'cloned repositories'
    );
    expect(normalizeNewProjectDirectory('/data/repos-extra', ports)).toBe('/data/repos-extra');
  });

  it('tests a child of the directory against FF_PROJECT_ROOT, so the root itself is allowed', () => {
    const rooted = createPorts({
      checkProjectLocation: vi.fn((target: string) =>
        target.startsWith('/sandbox/')
          ? { valid: true as const, path: target }
          : { valid: false as const, error: `Path ${target} is outside the project root /sandbox` }
      ),
    }).ports;

    expect(normalizeNewProjectDirectory('/sandbox', rooted)).toBe('/sandbox');
    expect(() => normalizeNewProjectDirectory('/elsewhere', rooted)).toThrow(
      'outside the project root'
    );
  });
});
