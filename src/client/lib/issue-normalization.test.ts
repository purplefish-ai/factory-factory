import { describe, expect, it } from 'vitest';
import { normalizeGitHubIssue, normalizeLinearIssue } from './issue-normalization';

describe('normalizeGitHubIssue', () => {
  it('keys the issue by its number and credits its author', () => {
    expect(
      normalizeGitHubIssue({
        number: 42,
        title: 'Fix login',
        url: 'https://github.com/example/repo/issues/42',
        createdAt: '2026-12-01T10:00:00.000Z',
        author: { login: 'octocat' },
      })
    ).toEqual({
      id: '42',
      displayId: '#42',
      title: 'Fix login',
      url: 'https://github.com/example/repo/issues/42',
      createdAt: '2026-12-01T10:00:00.000Z',
      author: 'octocat',
      provider: 'github',
      githubIssueNumber: 42,
    });
  });
});

describe('normalizeLinearIssue', () => {
  const issue = {
    id: 'issue-uuid',
    identifier: 'ENG-7',
    title: 'Add search',
    url: 'https://linear.app/example/issue/ENG-7',
    createdAt: '2026-12-02T10:00:00.000Z',
    creatorName: 'Ada',
  };

  it('keys the issue by its id and shows its identifier', () => {
    expect(normalizeLinearIssue(issue)).toEqual({
      id: 'issue-uuid',
      displayId: 'ENG-7',
      title: 'Add search',
      url: 'https://linear.app/example/issue/ENG-7',
      createdAt: '2026-12-02T10:00:00.000Z',
      author: 'Ada',
      provider: 'linear',
      linearIssueId: 'issue-uuid',
      linearIssueIdentifier: 'ENG-7',
    });
  });

  it('names an issue without a known creator Unknown', () => {
    expect(normalizeLinearIssue({ ...issue, creatorName: null }).author).toBe('Unknown');
  });
});
