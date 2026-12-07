import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecCommand = vi.fn();

vi.mock('@/backend/lib/shell', () => ({
  execCommand: (...args: unknown[]) => mockExecCommand(...args),
}));

import { GH_TIMEOUT_MS } from './constants';
import { checkRepositoryAvailability, createGithubRepository } from './repository';

describe('createGithubRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates a private repository with no owner so gh uses the signed-in user', async () => {
    mockExecCommand.mockResolvedValue({
      code: 0,
      stdout: 'https://github.com/octocat/my-app\n',
      stderr: '',
    });

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).resolves.toEqual({ url: 'https://github.com/octocat/my-app' });

    expect(mockExecCommand).toHaveBeenCalledWith(
      'gh',
      [
        'repo',
        'create',
        'my-app',
        '--private',
        '--source',
        '/p/my-app',
        '--remote',
        'origin',
        '--push',
      ],
      { timeout: GH_TIMEOUT_MS.repositoryCreate }
    );
  });

  it('passes --public only when asked', async () => {
    mockExecCommand.mockResolvedValue({ code: 0, stdout: '', stderr: '' });

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'public' })
    ).resolves.toEqual({ url: null });

    expect(mockExecCommand.mock.calls[0]?.[1]).toContain('--public');
    expect(mockExecCommand.mock.calls[0]?.[1]).not.toContain('--private');
  });

  it("throws gh's message without the command line", async () => {
    mockExecCommand.mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'GraphQL: Name already exists on this account (createRepository)\n',
    });

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).rejects.toThrow('GraphQL: Name already exists on this account (createRepository)');
  });

  it('explains a missing gh', async () => {
    mockExecCommand.mockRejectedValue(new Error('spawn gh ENOENT'));

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).rejects.toThrow('GitHub CLI (gh) is not installed');
  });

  it('reports a timeout plainly', async () => {
    mockExecCommand.mockResolvedValue({ code: 1, stdout: '', stderr: '', timedOut: true });

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).rejects.toThrow('GitHub did not respond in time');
  });
});

describe('checkRepositoryAvailability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is taken when the repository can be viewed', async () => {
    mockExecCommand.mockResolvedValue({ code: 0, stdout: '{"name":"my-app"}', stderr: '' });

    await expect(checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe('taken');
    expect(mockExecCommand).toHaveBeenCalledWith(
      'gh',
      ['repo', 'view', 'octocat/my-app', '--json', 'name'],
      { timeout: GH_TIMEOUT_MS.repositoryLookup }
    );
  });

  it('is available on a clear not-found', async () => {
    mockExecCommand.mockResolvedValue({
      code: 1,
      stdout: '',
      stderr: 'GraphQL: Could not resolve to a Repository with the name octocat/my-app.',
    });

    await expect(checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe('available');
  });

  it('is unknown when gh cannot answer', async () => {
    mockExecCommand.mockResolvedValue({ code: 1, stdout: '', stderr: 'dial tcp: no route' });
    await expect(checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe('unknown');

    mockExecCommand.mockRejectedValue(new Error('spawn gh ENOENT'));
    await expect(checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe('unknown');
  });
});
