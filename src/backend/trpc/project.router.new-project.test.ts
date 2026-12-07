import { describe, expect, it, vi } from 'vitest';
import { projectRouter } from './project.trpc';

function createCaller(newProject: Record<string, unknown>) {
  return projectRouter.createCaller({
    appContext: {
      services: {
        configService: { getCorsConfig: () => ({ allowedOrigins: [] }) },
        newProject,
      },
    },
  } as never);
}

const project = {
  id: 'p1',
  name: 'My App',
  slug: 'my-app',
  repoPath: '/projects/my-app',
  worktreeBasePath: '/worktrees/my-app',
  defaultBranch: 'main',
  githubOwner: null,
  githubRepo: null,
  startupScriptCommand: null,
  startupScriptPath: null,
  startupScriptTimeout: 300,
  isArchived: false,
  issueProvider: 'GITHUB',
  issueTrackerConfig: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
};

describe('projectRouter.createNew', () => {
  it('passes the name, startup script and GitHub choice through and returns a public project', async () => {
    const create = vi.fn().mockResolvedValue({
      status: 'created',
      project,
      github: { status: 'created', url: 'https://github.com/octocat/my-app' },
      usedFallbackIdentity: true,
    });
    const caller = createCaller({ create });

    const result = await caller.createNew({
      name: '  My App ',
      startupScriptCommand: 'pnpm i',
      github: { visibility: 'private' },
    });

    expect(create).toHaveBeenCalledWith({
      name: 'My App',
      startupScriptCommand: 'pnpm i',
      github: { visibility: 'private' },
    });
    expect(result).toMatchObject({
      status: 'created',
      usedFallbackIdentity: true,
      github: { status: 'created' },
      project: { slug: 'my-app' },
    });
  });

  it('defaults a GitHub request to private', async () => {
    const create = vi.fn().mockResolvedValue({
      status: 'created',
      project,
      github: { status: 'skipped' },
      usedFallbackIdentity: false,
    });

    await createCaller({ create }).createNew({ name: 'x', github: {} });

    expect(create).toHaveBeenCalledWith({ name: 'x', github: { visibility: 'private' } });
  });

  it('returns the orphaned-repository result unchanged', async () => {
    const failed = {
      status: 'registration_failed',
      error: 'boom',
      orphanedGithubRepository: { url: 'https://github.com/octocat/my-app' },
    };

    await expect(
      createCaller({ create: vi.fn().mockResolvedValue(failed) }).createNew({ name: 'x' })
    ).resolves.toEqual(failed);
  });

  it('rejects both startup script fields and a blank name before doing anything', async () => {
    const create = vi.fn();
    const caller = createCaller({ create });

    await expect(
      caller.createNew({ name: 'x', startupScriptCommand: 'a', startupScriptPath: 'b' })
    ).rejects.toThrow('Cannot specify both startupScriptCommand and startupScriptPath');
    await expect(caller.createNew({ name: '   ' })).rejects.toThrow('Project name is required');
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a request from an untrusted browser origin', async () => {
    const create = vi.fn();
    const caller = projectRouter.createCaller({
      requestTrust: { isLoopback: false, origin: 'https://evil.example' },
      appContext: {
        services: {
          configService: { getCorsConfig: () => ({ allowedOrigins: ['http://localhost:3000'] }) },
          newProject: { create },
        },
      },
    } as never);

    await expect(caller.createNew({ name: 'x' })).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('projectRouter new-project queries', () => {
  it('suggestNewLocation and checkGithubRepoName delegate to the flow', async () => {
    const describe_ = vi.fn().mockResolvedValue({ path: '/projects/my-app', available: true });
    const checkGithubName = vi
      .fn()
      .mockResolvedValue({ owner: 'octocat', name: 'my-app', availability: 'taken' });
    const caller = createCaller({ describe: describe_, checkGithubName });

    await expect(caller.suggestNewLocation({ name: 'My App' })).resolves.toMatchObject({
      available: true,
    });
    await expect(caller.checkGithubRepoName({ name: 'My App' })).resolves.toMatchObject({
      availability: 'taken',
    });
    expect(describe_).toHaveBeenCalledWith({ name: 'My App' });
    expect(checkGithubName).toHaveBeenCalledWith('My App');
  });
});

describe('projectRouter.publishToGithub', () => {
  it('defaults to private and returns the project and URL', async () => {
    const publishToGithub = vi
      .fn()
      .mockResolvedValue({ project, url: 'https://github.com/octocat/my-app' });

    const result = await createCaller({ publishToGithub }).publishToGithub({ projectId: 'p1' });

    expect(publishToGithub).toHaveBeenCalledWith({ projectId: 'p1', visibility: 'private' });
    expect(result).toMatchObject({ url: 'https://github.com/octocat/my-app' });
  });
});
