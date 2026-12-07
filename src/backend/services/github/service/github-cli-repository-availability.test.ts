import { execFile } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { githubCLIService } from './github-cli.service';
import { GH_TIMEOUT_MS } from './github-cli/constants';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('node:util', () => ({ promisify: (fn: unknown) => fn }));

const mockExecFile = vi.mocked(execFile);

function fails(stderr: string): void {
  mockExecFile.mockImplementationOnce(
    () => Promise.reject(Object.assign(new Error('Command failed'), { stderr })) as never
  );
}

describe('checkRepositoryAvailability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubCLIService.clearCaches();
  });

  it('is taken when the repository can be viewed', async () => {
    mockExecFile.mockImplementationOnce(
      () => Promise.resolve({ stdout: '{"name":"my-app"}', stderr: '' }) as never
    );

    await expect(githubCLIService.checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe(
      'taken'
    );
    expect(mockExecFile).toHaveBeenCalledWith(
      'gh',
      ['repo', 'view', 'octocat/my-app', '--json', 'name'],
      expect.objectContaining({ timeout: GH_TIMEOUT_MS.repositoryLookup })
    );
  });

  it('is available on a clear not-found', async () => {
    fails('GraphQL: Could not resolve to a Repository with the name octocat/my-app.');

    await expect(githubCLIService.checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe(
      'available'
    );
  });

  it('is unknown when gh cannot answer', async () => {
    fails('dial tcp: no route to host');

    await expect(githubCLIService.checkRepositoryAvailability('octocat', 'my-app')).resolves.toBe(
      'unknown'
    );
  });

  it('shares one process between identical concurrent checks', async () => {
    mockExecFile.mockImplementationOnce(
      () => Promise.resolve({ stdout: '{"name":"my-app"}', stderr: '' }) as never
    );

    const results = await Promise.all([
      githubCLIService.checkRepositoryAvailability('octocat', 'my-app'),
      githubCLIService.checkRepositoryAvailability('octocat', 'my-app'),
    ]);

    expect(results).toEqual(['taken', 'taken']);
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it('fails fast after a rate limit instead of spawning again', async () => {
    fails('API rate limit exceeded for user');
    await githubCLIService.checkRepositoryAvailability('octocat', 'a');

    await expect(githubCLIService.checkRepositoryAvailability('octocat', 'b')).resolves.toBe(
      'unknown'
    );
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });
});
