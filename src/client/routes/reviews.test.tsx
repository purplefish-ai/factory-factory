// @vitest-environment jsdom

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StoryTrpcProvider, STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import type { PRWithFullDetails } from '@/shared/github-types';
import { deferred } from '@/test-utils/deferred';
import { settle, waitForCheck } from '@/test-utils/react-act';
import ReviewsPage from './reviews';

type Project = {
  id: string;
  slug: string;
  name: string;
  githubOwner: string | null;
  githubRepo: string | null;
};

let projects: Project[];
let slug: string;
let mobile = false;
let requests: Array<{ path: string; input: unknown }>;
let respond: Record<string, (input: unknown) => unknown>;

vi.mock('react-router', () => ({
  useSearchParams: () => [new URLSearchParams()],
  useParams: () => ({ slug }),
}));

vi.mock('@/client/layouts/app-shell/project-header', () => ({
  ProjectHeader: ({ project }: { project: { name: string } }) =>
    createElement('nav', null, project.name),
}));

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile }));

const reviewRequest = {
  number: 1,
  title: 'Test PR',
  url: 'https://example.com/pr/1',
  author: { login: 'alice' },
  repository: { nameWithOwner: 'org/repo' },
  createdAt: '2024-01-01T00:00:00Z',
  isDraft: false,
  reviewDecision: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
};

let container: HTMLDivElement;
let root: Root;

const requestsFor = (path: string) =>
  requests.filter((request) => request.path === path).map((request) => request.input);

function Providers({ children }: { children: ReactNode }) {
  return (
    <StoryTrpcProvider
      onRequest={(path, input) => requests.push({ path, input })}
      handlers={{
        'project.getBySlug': (input) => respond['project.getBySlug']?.(input),
        'prReview.listReviewRequests': (input) => respond['prReview.listReviewRequests']?.(input),
        'prReview.getPRDetails': (input) =>
          respond['prReview.getPRDetails']?.(input) ?? STORY_TRPC_PENDING,
        'prReview.getDiff': (input) => respond['prReview.getDiff']?.(input) ?? STORY_TRPC_PENDING,
      }}
    >
      {children}
    </StoryTrpcProvider>
  );
}

async function render() {
  act(() =>
    root.render(
      <Providers>
        <ReviewsPage />
      </Providers>
    )
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  projects = [
    { id: 'alpha-id', slug: 'alpha', name: 'Alpha', githubOwner: 'org', githubRepo: 'repo' },
    { id: 'beta-id', slug: 'beta', name: 'Beta', githubOwner: 'org', githubRepo: 'repo' },
  ];
  slug = 'alpha';
  mobile = false;
  requests = [];
  respond = {
    'project.getBySlug': (input) =>
      projects.find((project) => project.slug === (input as { slug: string }).slug) ?? null,
    'prReview.listReviewRequests': () => ({
      prs: [reviewRequest],
      health: { isInstalled: true, isAuthenticated: true },
      error: null,
    }),
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('project reviews route', () => {
  it('loads reviews for the canonical project under its shared project header', async () => {
    await render();
    await waitForCheck(() => expect(container.textContent).toContain('Test PR'));
    expect(container.querySelector('nav')?.textContent).toBe('Alpha');
    expect(requestsFor('project.getBySlug')).toEqual([{ slug: 'alpha' }]);
    expect(requestsFor('prReview.listReviewRequests')).toEqual([{ projectId: 'alpha-id' }]);
  });

  it.each([null, 'repo repo:foreign/repo'])(
    'does not query reviews or details for unlinked or invalid repository %s',
    async (repo) => {
      projects[0] = { ...projects[0]!, githubRepo: repo };
      await render();
      await waitForCheck(() =>
        expect(container.textContent).toMatch(/linked GitHub repository|Invalid GitHub repository/)
      );
      expect(requestsFor('prReview.listReviewRequests')).toEqual([]);
      expect(requestsFor('prReview.getPRDetails')).toEqual([]);
    }
  );

  it('waits for the project before loading reviews', async () => {
    respond['project.getBySlug'] = () => STORY_TRPC_PENDING;
    await render();
    expect(container.textContent).toContain('Loading project…');
    expect(container.textContent).not.toContain('Project not found');
    expect(requestsFor('prReview.listReviewRequests')).toEqual([]);
  });

  it.each([
    ['a missing project', 'gamma'],
    ['no project slug', ''],
  ])('reports %s', async (_label, missingSlug) => {
    slug = missingSlug;
    await render();
    await waitForCheck(() => expect(container.textContent).toContain('Project not found'));
    expect(container.textContent).not.toContain('Loading project…');
  });

  it('shows project and review failures with Retry', async () => {
    let projectFails = true;
    const getProject = respond['project.getBySlug']!;
    respond['project.getBySlug'] = (input) => {
      if (projectFails) {
        throw new Error('project offline');
      }
      return getProject(input);
    };
    respond['prReview.listReviewRequests'] = () => {
      throw new Error('review offline');
    };
    await render();
    await waitForCheck(() => expect(container.textContent).toContain('project offline'));
    projectFails = false;
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Retry'
    );
    act(() => retry?.click());
    await waitForCheck(() => expect(container.textContent).toContain('review offline'));
    expect(container.textContent).toContain('Retry');
  });

  it('closes the phone detail sheet when the project changes', async () => {
    mobile = true;
    await render();
    await waitForCheck(() => expect(container.textContent).toContain('Test PR'));
    act(() => container.querySelector<HTMLButtonElement>('[data-review-row]')?.click());
    await waitForCheck(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    slug = 'beta';
    await render();
    await waitForCheck(() => expect(container.querySelector('nav')?.textContent).toBe('Beta'));
    await waitForCheck(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it('never shows late details from the previous project and repository', async () => {
    serveReviewsPerRepository();
    const oldDetails = deferred<PRWithFullDetails>();
    respond['prReview.getPRDetails'] = (input) =>
      inputField(input, 'repo') === 'org/repo' ? oldDetails.promise : undefined;

    await render();
    await waitForCheck(() => expect(container.textContent).toContain('Loading pull request…'));
    expect(requestsFor('prReview.getPRDetails')).toEqual([{ repo: 'org/repo', number: 1 }]);

    slug = 'beta';
    await render();
    await waitForCheck(() => expect(container.textContent).toContain('Beta PR'));
    await act(async () => oldDetails.resolve(details('org/repo', 'Alpha late details')));
    await settle();
    expect(container.textContent).not.toContain('Alpha late details');
    expect(container.textContent).toContain('Loading pull request…');
    expect(requestsFor('prReview.getPRDetails')).toContainEqual({ repo: 'other/repo', number: 1 });
  });

  it('never shows a late diff from the previous project and repository', async () => {
    serveReviewsPerRepository();
    const oldDiff = deferred<{ diff: string }>();
    respond['prReview.getPRDetails'] = (input) =>
      inputField(input, 'repo') === 'org/repo' ? details('org/repo', 'Alpha details') : undefined;
    respond['prReview.getDiff'] = (input) =>
      inputField(input, 'repo') === 'org/repo' ? oldDiff.promise : undefined;

    await render();
    await waitForCheck(() =>
      expect(container.querySelector('h2')?.textContent).toBe('Alpha details')
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    });
    await waitForCheck(() => expect(container.textContent).toContain('Loading diff…'));

    // Switch to a project on another repository while Alpha's diff is in flight.
    respond['prReview.getPRDetails'] = (input) =>
      details(inputField(input, 'repo') ?? '', 'Beta details');
    slug = 'beta';
    await render();
    await waitForCheck(() =>
      expect(container.querySelector('h2')?.textContent).toBe('Beta details')
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    });
    await act(async () => oldDiff.resolve({ diff: OLD_DIFF }));
    await settle();
    expect(container.textContent).not.toContain('old.ts');
    expect(container.textContent).toContain('Loading diff…');
    expect(requestsFor('prReview.getDiff')).toEqual([
      { repo: 'org/repo', number: 1 },
      { repo: 'other/repo', number: 1 },
    ]);
  });
});

/** Alpha lists `org/repo#1`, Beta (moved to `other/repo`) lists `other/repo#1`. */
function serveReviewsPerRepository() {
  projects[1] = { ...projects[1]!, githubOwner: 'other', githubRepo: 'repo' };
  respond['prReview.listReviewRequests'] = (input) => {
    const project = projects.find((item) => item.id === inputField(input, 'projectId'));
    return {
      prs: [
        {
          ...reviewRequest,
          title: `${project?.name} PR`,
          repository: { nameWithOwner: `${project?.githubOwner}/${project?.githubRepo}` },
        },
      ],
      health: { isInstalled: true, isAuthenticated: true },
      error: null,
    };
  };
}

const OLD_DIFF = ['diff --', 'git a/old.ts b/old.ts\n@@ -1 +1 @@\n-a\n+b'].join('');

function inputField(input: unknown, field: 'repo' | 'projectId'): string | undefined {
  const value: unknown =
    typeof input === 'object' && input !== null && field in input
      ? (input as Record<string, unknown>)[field]
      : undefined;
  return typeof value === 'string' ? value : undefined;
}

function details(repo: string, title: string): PRWithFullDetails {
  return {
    ...reviewRequest,
    title,
    repository: { name: 'repo', nameWithOwner: repo },
    updatedAt: reviewRequest.createdAt,
    state: 'OPEN',
    statusCheckRollup: null,
    reviews: [],
    comments: [],
    labels: [],
    headRefName: 'feature',
    baseRefName: 'main',
    mergeStateStatus: 'CLEAN',
  };
}
