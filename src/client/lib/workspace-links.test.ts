import { describe, expect, it } from 'vitest';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { formatDateTime } from './date-time';
import {
  getConversationSummaryTitle,
  getWorkspaceIssueLink,
  getWorkspacePrLink,
  hasWorkspaceLinks,
} from './workspace-links';

const linear = {
  linearIssueIdentifier: 'ENG-42',
  linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
};
const github = {
  githubIssueNumber: 1905,
  githubIssueUrl: 'https://github.com/example/repo/issues/1905',
};

describe('getWorkspaceIssueLink', () => {
  it('links a Linear issue by its identifier', () => {
    expect(getWorkspaceIssueLink(linear)).toEqual({
      label: 'ENG-42',
      url: 'https://linear.app/example/issue/ENG-42',
      provider: 'linear',
    });
  });

  it('links a GitHub issue by its number', () => {
    expect(getWorkspaceIssueLink(github)).toEqual({
      label: '#1905',
      url: 'https://github.com/example/repo/issues/1905',
      provider: 'github',
    });
  });

  it('labels and opens the same issue when both providers have a link, preferring Linear', () => {
    expect(getWorkspaceIssueLink({ ...github, ...linear })).toEqual({
      label: 'ENG-42',
      url: 'https://linear.app/example/issue/ENG-42',
      provider: 'linear',
    });
  });

  it('prefers the issue that can be opened when only one has a URL', () => {
    expect(getWorkspaceIssueLink({ ...github, ...linear, linearIssueUrl: null })).toMatchObject({
      label: '#1905',
      provider: 'github',
    });
    expect(getWorkspaceIssueLink({ ...github, ...linear, githubIssueUrl: null })).toMatchObject({
      label: 'ENG-42',
      provider: 'linear',
    });
  });

  it('links only web URLs, falling back to the other provider', () => {
    expect(
      getWorkspaceIssueLink({ ...github, ...linear, linearIssueUrl: 'javascript:alert(1)' })
    ).toMatchObject({ label: '#1905', provider: 'github' });
    expect(getWorkspaceIssueLink({ ...github, githubIssueUrl: 'not a url' })).toBeNull();
    expect(
      getWorkspacePrLink({ id: 'ws', prUrl: 'javascript:alert(1)', prNumber: 57, prState: 'OPEN' })
    ).toBeNull();
  });

  it('shows nothing for an issue without a URL or a label', () => {
    expect(getWorkspaceIssueLink({ ...linear, linearIssueUrl: null })).toBeNull();
    expect(getWorkspaceIssueLink({ ...github, githubIssueUrl: undefined })).toBeNull();
    expect(getWorkspaceIssueLink({ linearIssueUrl: linear.linearIssueUrl })).toBeNull();
    expect(getWorkspaceIssueLink({})).toBeNull();
  });
});

const pr: WorkspacePullRequest = {
  id: 'pr-1',
  url: 'https://github.com/example/repo/pull/57',
  number: 57,
  title: null,
  headRefName: null,
  baseRefName: null,
  state: 'OPEN',
  reviewState: null,
  ciStatus: 'UNKNOWN',
  hasMergeConflict: false,
  syncedAt: null,
};

describe('getWorkspacePrLink', () => {
  it('links the selected pull request in any state once it has a number', () => {
    expect(getWorkspacePrLink({ id: 'ws', prs: [{ ...pr, state: 'MERGED' }] })).toMatchObject({
      number: 57,
      state: 'MERGED',
    });
  });

  it('links the selected pull request once it has a number and a state', () => {
    expect(getWorkspacePrLink({ id: 'ws', prs: [pr] })).toMatchObject({
      number: 57,
      url: pr.url,
    });
    expect(
      getWorkspacePrLink({ id: 'ws', prUrl: pr.url, prNumber: 57, prState: 'DRAFT' })
    ).toMatchObject({ number: 57, url: pr.url, state: 'DRAFT' });
  });

  it('links nothing for a pull request without a number or state', () => {
    expect(getWorkspacePrLink({ id: 'ws', prs: [] })).toBeNull();
    expect(getWorkspacePrLink({ id: 'ws', prUrl: pr.url, prNumber: null })).toBeNull();
    expect(getWorkspacePrLink({ id: 'ws', prUrl: pr.url, prNumber: 57, prState: 'NONE' })).toBe(
      null
    );
  });
});

describe('hasWorkspaceLinks', () => {
  it('is true for an issue, a selected pull request or a PR collection', () => {
    expect(hasWorkspaceLinks({ id: 'ws', ...github })).toBe(true);
    expect(hasWorkspaceLinks({ id: 'ws', prUrl: pr.url, prNumber: 57, prState: 'OPEN' })).toBe(
      true
    );
    expect(hasWorkspaceLinks({ id: 'ws', prs: [{ ...pr, state: 'NONE', number: null }] })).toBe(
      true
    );
    expect(hasWorkspaceLinks({ id: 'ws', prs: [] })).toBe(false);
  });
});

it('titles a conversation summary with its full text and update time', () => {
  const generatedAt = '2026-10-31T12:00:00.000Z';
  expect(getConversationSummaryTitle({ summary: 'Testing the fix.', generatedAt })).toBe(
    `Testing the fix.\nSummary updated ${formatDateTime(generatedAt)}`
  );
});
