import { execFile } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { githubCLIService } from './github-cli.service';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('node:util', () => ({ promisify: (fn: unknown) => fn }));

const mockExecFile = vi.mocked(execFile);
const url = 'https://github.com/Example-Owner/Example-Repo/pull/42';
const candidate = {
  url,
  number: 42,
  createdAt: '2026-01-01T12:00:01Z',
  headRef: 'developer/Feature',
  baseRef: 'main',
  headRepo: 'EXAMPLE-OWNER/example-repo',
  baseRepo: 'Example-Owner/Example-Repo',
};

function response(stdout: string): void {
  mockExecFile.mockImplementationOnce(() => Promise.resolve({ stdout, stderr: '' }) as never);
}

function candidates(entries: unknown[]): void {
  response(JSON.stringify(entries));
}

function lookup(overrides: { startedAt?: Date; completedAt?: Date; signal?: AbortSignal } = {}) {
  return githubCLIService.findRecentlyCreatedPR({
    repository: { owner: 'example-owner', repo: 'example-repo' },
    headBranch: 'developer/Feature',
    baseBranch: 'main',
    startedAt: new Date('2026-01-01T12:00:00.250Z'),
    completedAt: new Date('2026-01-01T12:00:02.750Z'),
    signal: new AbortController().signal,
    ...overrides,
  });
}

describe('findRecentlyCreatedPR', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    githubCLIService.clearCaches();
  });

  it('matches a unique open PR using the exact REST filters and caller signal', async () => {
    candidates([{ ...candidate, state: 'open' }]);
    const { signal } = new AbortController();
    await expect(lookup({ signal })).resolves.toBe(url);
    expect(mockExecFile).toHaveBeenCalledExactlyOnceWith(
      'gh',
      [
        'api',
        'repos/example-owner/example-repo/pulls',
        '--method',
        'GET',
        '--hostname',
        'github.com',
        '--raw-field',
        'state=all',
        '--raw-field',
        'head=example-owner:developer/Feature',
        '--raw-field',
        'base=main',
        '--raw-field',
        'sort=created',
        '--raw-field',
        'direction=desc',
        '--raw-field',
        'per_page=100',
        '--jq',
        expect.any(String),
      ],
      expect.objectContaining({ signal })
    );
  });

  it('matches a unique closed and merged PR', async () => {
    candidates([{ ...candidate, state: 'closed', merged_at: '2026-01-01T12:00:02Z' }]);
    await expect(lookup()).resolves.toBe(url);
  });

  it('declines an empty page', async () => {
    candidates([]);
    await expect(lookup()).resolves.toBeNull();
  });

  it('declines multiple exact candidates', async () => {
    candidates([candidate, { ...candidate, number: 43, url: url.replace('42', '43') }]);
    await expect(lookup()).resolves.toBeNull();
  });

  it.each([
    ['fork with the same head ref', { headRepo: 'other-owner/example-repo' }],
    ['different head repository under the same account', { headRepo: 'example-owner/fork' }],
    ['deleted head repository', { headRepo: null }],
    ['different base repository', { baseRepo: 'example-owner/fork' }],
    ['different base', { baseRef: 'develop' }],
    ['case mismatch in the head', { headRef: 'developer/feature' }],
    ['case mismatch in the base', { baseRef: 'Main' }],
    ['PR timestamp during the partial start second', { createdAt: '2026-01-01T12:00:00Z' }],
    ['PR timestamp after the completion second', { createdAt: '2026-01-01T12:00:03Z' }],
    ['URL for a different repository', { url: url.replace('Example-Repo', 'other-repo') }],
    ['URL for a different PR number', { url: url.replace('/42', '/43') }],
    ['URL with an extra path', { url: `${url}/files` }],
    ['URL with a query', { url: `${url}?x=1` }],
    ['URL with a similar hostname', { url: url.replace('github.com', 'github.com.example') }],
  ])('ignores %s', async (_case, fields) => {
    candidates([{ ...candidate, ...fields }]);
    await expect(lookup()).resolves.toBeNull();
  });

  it('keeps exactly one eligible PR among unrelated and older results', async () => {
    candidates([
      { ...candidate, number: 41, headRepo: 'other-owner/example-repo' },
      { ...candidate, number: 40, createdAt: '2026-01-01T11:00:00Z' },
      candidate,
    ]);
    await expect(lookup()).resolves.toBe(url);
  });

  it.each([
    ['invalid JSON', '<invalid>'],
    ['a non-array response', '{}'],
    ['an invalid creation timestamp', JSON.stringify([{ ...candidate, createdAt: 'yesterday' }])],
    [
      'a malformed row beside a viable candidate',
      JSON.stringify([candidate, { ...candidate, number: null }]),
    ],
  ])('declines %s', async (_case, stdout) => {
    response(stdout);
    await expect(lookup()).resolves.toBeNull();
  });

  it.each([100, 101])('declines a result page with %i candidates', async (count) => {
    candidates([
      candidate,
      ...Array.from({ length: count - 1 }, () => ({
        ...candidate,
        createdAt: '2026-01-01T11:00:00Z',
      })),
    ]);
    await expect(lookup()).resolves.toBeNull();
    expect(mockExecFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an invalid start', new Date(Number.NaN), new Date('2026-01-01T12:00:02Z')],
    ['an invalid completion', new Date('2026-01-01T12:00:00Z'), new Date(Number.NaN)],
    ['an inverted window', new Date('2026-01-01T12:00:02Z'), new Date('2026-01-01T12:00:00Z')],
    [
      'a window over 15 minutes',
      new Date('2026-01-01T12:00:00Z'),
      new Date('2026-01-01T12:15:00.001Z'),
    ],
    [
      'a window with no whole-second timestamp',
      new Date('2026-01-01T12:00:00.001Z'),
      new Date('2026-01-01T12:00:00.999Z'),
    ],
  ])('skips the GitHub read for %s', async (_case, startedAt, completedAt) => {
    await expect(lookup({ startedAt, completedAt })).resolves.toBeNull();
    expect(mockExecFile).not.toHaveBeenCalled();
  });

  it('includes the whole start and completion seconds', async () => {
    const createdAt = '2026-01-01T12:00:01Z';
    candidates([{ ...candidate, createdAt }]);
    await expect(
      lookup({ startedAt: new Date(createdAt), completedAt: new Date(createdAt) })
    ).resolves.toBe(url);
  });

  // The dates are scrubbed. Each fixture retains the observed time-of-day and boundaries.
  it.each([
    ['15:30:51.082', '15:30:54', '15:30:55.955'],
    ['15:39:07.058', '15:39:09', '15:39:11.074'],
    ['17:15:34.036', '17:15:36', '17:15:39.253'],
    ['17:18:17.302', '17:18:19', '17:18:20.446'],
    ['18:17:52.062', '18:17:54', '18:17:56.301'],
    ['15:24:17.474', '15:24:19', '15:24:40.469'],
  ])('matches across the observed window %s / %s / %s', async (start, creation, completion) => {
    candidates([{ ...candidate, createdAt: `2026-01-02T${creation}Z` }]);
    await expect(
      lookup({
        startedAt: new Date(`2026-01-02T${start}Z`),
        completedAt: new Date(`2026-01-02T${completion}Z`),
      })
    ).resolves.toBe(url);
  });
});
