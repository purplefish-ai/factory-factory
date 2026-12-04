// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IssueProvider } from '@/shared/core';

const mocks = vi.hoisted(() => ({
  githubUseQuery: vi.fn(),
  linearUseQuery: vi.fn(),
  shouldSyncHealth: vi.fn(),
  syncHealth: vi.fn(),
  checkCLIHealth: {
    setData: vi.fn(),
    fetch: vi.fn(),
    invalidate: vi.fn(),
  },
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({ admin: { checkCLIHealth: mocks.checkCLIHealth } }),
    github: {
      listIssuesForProject: { useQuery: mocks.githubUseQuery },
    },
    linear: {
      listIssuesForProject: { useQuery: mocks.linearUseQuery },
    },
  },
}));

vi.mock('@/client/data/cli-health-cache', () => ({
  shouldSyncGitHubCLIHealthFromIssuesResponse: mocks.shouldSyncHealth,
  syncGitHubCLIHealth: mocks.syncHealth,
}));

import { useProjectIssues } from './use-project-issues';

type HookResult = ReturnType<typeof useProjectIssues>;

interface HarnessProps {
  projectId: string | undefined;
  issueProvider: IssueProvider;
  workspaceIssueLinks?: Array<{ githubIssueNumber: number | null; linearIssueId: string | null }>;
  resultRef: { current: HookResult | null };
}

function Harness({ projectId, issueProvider, workspaceIssueLinks, resultRef }: HarnessProps) {
  resultRef.current = useProjectIssues(projectId, issueProvider, {
    workspaceIssueLinks,
  });
  return null;
}

const githubHealth = { isInstalled: true, isAuthenticated: true };
const githubRefetch = vi.fn();
const linearRefetch = vi.fn();

function githubQueryResult() {
  return {
    data: {
      issues: [
        {
          number: 42,
          title: 'GitHub issue',
          url: 'https://github.com/purplefish-ai/factory-factory/issues/42',
          createdAt: '2026-07-17T10:00:00.000Z',
          author: { login: 'octocat' },
        },
      ],
      health: githubHealth,
      error: null,
    },
    isLoading: true,
    refetch: githubRefetch,
  };
}

function linearQueryResult() {
  return {
    data: {
      issues: [
        {
          id: 'linear-42',
          identifier: 'FF-42',
          title: 'Linear issue',
          url: 'https://linear.app/factory/issue/FF-42',
          createdAt: '2026-07-17T11:00:00.000Z',
          creatorName: null,
        },
      ],
      error: null,
    },
    isLoading: false,
    refetch: linearRefetch,
  };
}

describe('useProjectIssues', () => {
  let container: HTMLDivElement;
  let root: Root;
  const resultRef: { current: HookResult | null } = { current: null };

  function render(
    projectId: string | undefined,
    issueProvider: IssueProvider,
    workspaceIssueLinks: HarnessProps['workspaceIssueLinks'] = []
  ) {
    flushSync(() => {
      root.render(
        createElement(Harness, { projectId, issueProvider, workspaceIssueLinks, resultRef })
      );
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.githubUseQuery.mockReturnValue(githubQueryResult());
    mocks.linearUseQuery.mockReturnValue(linearQueryResult());
    mocks.shouldSyncHealth.mockReturnValue(true);
    resultRef.current = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    root.unmount();
    container.remove();
  });

  it('loads and normalizes GitHub issues with the shared query policy', () => {
    render('project-1', IssueProvider.GITHUB);

    expect(mocks.githubUseQuery).toHaveBeenCalledWith(
      { projectId: 'project-1' },
      { enabled: true, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(mocks.linearUseQuery).toHaveBeenCalledWith(
      { projectId: 'project-1' },
      { enabled: false, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(resultRef.current).toMatchObject({
      isLoading: true,
      refetch: githubRefetch,
    });
    // The polled list carries no bodies; the board renders every field below.
    expect(resultRef.current?.issues).toStrictEqual([
      {
        id: '42',
        displayId: '#42',
        title: 'GitHub issue',
        url: 'https://github.com/purplefish-ai/factory-factory/issues/42',
        createdAt: '2026-07-17T10:00:00.000Z',
        author: 'octocat',
        provider: 'github',
        githubIssueNumber: 42,
      },
    ]);
    expect(mocks.shouldSyncHealth).toHaveBeenCalledWith(githubHealth, null);
    expect(mocks.syncHealth).toHaveBeenCalledWith(mocks.checkCLIHealth, githubHealth);
  });

  it('selects and normalizes only Linear issue state', () => {
    render('project-1', IssueProvider.LINEAR);

    expect(mocks.githubUseQuery).toHaveBeenCalledWith(
      { projectId: 'project-1' },
      { enabled: false, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(mocks.linearUseQuery).toHaveBeenCalledWith(
      { projectId: 'project-1' },
      { enabled: true, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(resultRef.current).toMatchObject({
      isLoading: false,
      refetch: linearRefetch,
    });
    expect(resultRef.current?.issues).toStrictEqual([
      {
        id: 'linear-42',
        displayId: 'FF-42',
        title: 'Linear issue',
        url: 'https://linear.app/factory/issue/FF-42',
        createdAt: '2026-07-17T11:00:00.000Z',
        author: 'Unknown',
        provider: 'linear',
        linearIssueId: 'linear-42',
        linearIssueIdentifier: 'FF-42',
      },
    ]);
    expect(mocks.shouldSyncHealth).not.toHaveBeenCalled();
    expect(mocks.syncHealth).not.toHaveBeenCalled();
  });

  it('handles provider responses without an issues collection while loading', () => {
    mocks.githubUseQuery.mockReturnValue({
      data: { health: githubHealth, error: null },
      isLoading: true,
      refetch: githubRefetch,
    });

    render('project-1', IssueProvider.GITHUB);

    expect(resultRef.current).toMatchObject({
      issues: undefined,
      isLoading: true,
      refetch: githubRefetch,
    });
  });

  it('disables both provider queries without a project', () => {
    render(undefined, IssueProvider.GITHUB);

    expect(mocks.githubUseQuery).toHaveBeenCalledWith(
      { projectId: '' },
      { enabled: false, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(mocks.linearUseQuery).toHaveBeenCalledWith(
      { projectId: '' },
      { enabled: false, refetchInterval: 60_000, staleTime: 30_000 }
    );
    expect(mocks.shouldSyncHealth).not.toHaveBeenCalled();
    expect(mocks.syncHealth).not.toHaveBeenCalled();
    expect(resultRef.current).toMatchObject({
      status: 'no-project',
      isLoading: false,
      issues: undefined,
    });
  });

  it('does not overwrite GitHub health when the response is not eligible', () => {
    mocks.shouldSyncHealth.mockReturnValue(false);

    render('project-1', IssueProvider.GITHUB);

    expect(mocks.shouldSyncHealth).toHaveBeenCalledWith(githubHealth, null);
    expect(mocks.syncHealth).not.toHaveBeenCalled();
  });

  it('reconciles provider results with newer linked-workspace state', () => {
    render('project-1', IssueProvider.GITHUB, [{ githubIssueNumber: 42, linearIssueId: null }]);

    expect(resultRef.current?.issues).toStrictEqual([]);
  });
  it('distinguishes a disconnected integration from an empty assigned list', () => {
    mocks.githubUseQuery.mockReturnValue({
      ...githubQueryResult(),
      isLoading: false,
      data: { issues: [], health: { isInstalled: false, isAuthenticated: false }, error: null },
    });
    render('project-1', IssueProvider.GITHUB);
    expect(resultRef.current?.status).toBe('not-connected');
    mocks.githubUseQuery.mockReturnValue({
      ...githubQueryResult(),
      isLoading: false,
      data: { issues: [], health: githubHealth, error: null },
    });
    render('project-1', IssueProvider.GITHUB);
    expect(resultRef.current?.status).toBe('ready');
  });

  it('surfaces API and transport errors rather than an empty list', () => {
    mocks.linearUseQuery.mockReturnValue({
      ...linearQueryResult(),
      data: { issues: [], error: 'Linear is unavailable' },
    });
    render('project-1', IssueProvider.LINEAR);
    expect(resultRef.current).toMatchObject({ status: 'error', error: 'Linear is unavailable' });
    mocks.githubUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('Network offline'),
      refetch: githubRefetch,
    });
    render('project-1', IssueProvider.GITHUB);
    expect(resultRef.current).toMatchObject({ status: 'error', error: 'Network offline' });
  });

  it('recognizes Linear project configuration errors and GitHub repository configuration errors', () => {
    mocks.linearUseQuery.mockReturnValue({
      ...linearQueryResult(),
      data: { issues: [], error: 'Linear not configured for this project' },
    });
    render('project-1', IssueProvider.LINEAR);
    expect(resultRef.current?.status).toBe('not-connected');
    mocks.githubUseQuery.mockReturnValue({
      ...githubQueryResult(),
      data: { issues: [], error: 'Project is not linked to a GitHub repository' },
    });
    render('project-1', IssueProvider.GITHUB);
    expect(resultRef.current?.status).toBe('not-connected');
  });
});
