import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecCommand = vi.fn();

vi.mock('@/backend/lib/shell', () => ({
  execCommand: (...args: unknown[]) => mockExecCommand(...args),
}));

import { GH_TIMEOUT_MS } from './constants';
import { createGithubRepository } from './repository';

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

  it('keeps the original error as the cause', async () => {
    const original = new Error('spawn gh EACCES');
    mockExecCommand.mockRejectedValue(original);

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).rejects.toMatchObject({ cause: original });
  });

  it('reports a timeout plainly', async () => {
    mockExecCommand.mockResolvedValue({ code: 1, stdout: '', stderr: '', timedOut: true });

    await expect(
      createGithubRepository({ repoPath: '/p/my-app', name: 'my-app', visibility: 'private' })
    ).rejects.toThrow('GitHub did not respond in time');
  });
});
