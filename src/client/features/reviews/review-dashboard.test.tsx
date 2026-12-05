// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { createStoryTrpcClient, STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import type { PRWithFullDetails } from '@/shared/github-types';
import { deferred } from '@/test-utils/deferred';
import { settle, waitForCheck } from '@/test-utils/react-act';
import { ReviewDashboard } from './review-dashboard';
import type { ReviewRequest } from './types';

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: { ...toasts, warning: vi.fn() } }));

let mobile = false;
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile }));

const PROJECT = { id: 'alpha-id', githubOwner: 'org', githubRepo: 'repo' };

function reviewRequest(number: number, repo = 'org/repo'): ReviewRequest {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    author: { login: 'alice' },
    repository: { nameWithOwner: repo },
    createdAt: '2026-01-01T00:00:00Z',
    isDraft: false,
    reviewDecision: null,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
  };
}

function prDetails(number: number): PRWithFullDetails {
  return {
    ...reviewRequest(number),
    title: `PR ${number} details`,
    repository: { name: 'repo', nameWithOwner: 'org/repo' },
    updatedAt: '2026-01-01T00:00:00Z',
    state: 'OPEN',
    statusCheckRollup: null,
    reviews: [],
    comments: [],
    labels: [],
    headRefName: `feature-${number}`,
    baseRefName: 'main',
    mergeStateStatus: 'CLEAN',
  };
}

const numberOf = (input: unknown) => z.object({ number: z.number() }).parse(input).number;

function diffFor(number: number) {
  return `diff --git a/file-${number}.ts b/file-${number}.ts\n@@ -1 +1 @@\n-old\n+new`;
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let requests: Array<{ path: string; input: unknown }>;
let prs: ReviewRequest[];
let respond: Record<string, (input: unknown) => unknown>;

const requestsFor = (path: string) =>
  requests.filter((request) => request.path === path).map((request) => request.input);

function render(search = '') {
  const client = createStoryTrpcClient({
    onRequest: (path, input) => requests.push({ path, input }),
    handlers: {
      'prReview.listReviewRequests': (input) => respond['prReview.listReviewRequests']?.(input),
      'prReview.getPRDetails': (input) => respond['prReview.getPRDetails']?.(input),
      'prReview.getDiff': (input) => respond['prReview.getDiff']?.(input),
      'prReview.submitReview': (input) => respond['prReview.submitReview']?.(input),
    },
  });
  act(() =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/projects/alpha/reviews${search}`]}>
            <ReviewDashboard project={PROJECT} />
          </MemoryRouter>
        </QueryClientProvider>
      </trpc.Provider>
    )
  );
}

/** Serves a new review list and waits for the dashboard to show it. */
async function refreshList(next: ReviewRequest[]) {
  prs = next;
  await act(() => queryClient.refetchQueries({ queryKey: [['prReview', 'listReviewRequests']] }));
  await waitForCheck(() => expect(rows()).toHaveLength(next.length));
}

const rows = () => [...container.querySelectorAll<HTMLButtonElement>('[data-review-row]')];
const row = (number: number) => rows().find((item) => item.textContent?.includes(`#${number}`));
/** `PR <number>` for the selected row, whether it shows the request or loaded details. */
const selectedTitle = () => {
  const number = container
    .querySelector('[data-review-row][aria-current="true"]')
    ?.textContent?.match(/#(\d+)/)?.[1];
  return number ? `PR ${number}` : undefined;
};
const heading = () => container.querySelector('h2')?.textContent;
const approveButton = () =>
  container.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="Shift+A"]');
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === label);
const fileNames = () =>
  [...container.querySelectorAll('[data-testid="diff-file-name"]')].map((el) => el.textContent);

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  mobile = false;
  requests = [];
  prs = [reviewRequest(1), reviewRequest(2)];
  respond = {
    'prReview.listReviewRequests': () => ({
      prs,
      health: { isInstalled: true, isAuthenticated: true },
      error: null,
    }),
    'prReview.getPRDetails': (input) => prDetails(numberOf(input)),
    'prReview.getDiff': (input) => ({ diff: diffFor(numberOf(input)) }),
    'prReview.submitReview': () => ({ success: true }),
  };
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('ReviewDashboard details', () => {
  it('shows the selected PR details, fetching each PR once', async () => {
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    act(() => row(2)?.click());
    await waitForCheck(() => expect(heading()).toBe('PR 2 details'));
    act(() => row(1)?.click());
    expect(heading()).toBe('PR 1 details');
    expect(requestsFor('prReview.getPRDetails')).toEqual([
      { repo: 'org/repo', number: 1 },
      { repo: 'org/repo', number: 2 },
    ]);
  });

  it('shows loading while details load', async () => {
    respond['prReview.getPRDetails'] = () => STORY_TRPC_PENDING;
    render();
    await waitForCheck(() => expect(container.textContent).toContain('Loading pull request…'));
    expect(container.textContent).not.toContain('No PR selected');
  });

  it('shows a details failure with Retry instead of an empty panel', async () => {
    let fail = true;
    respond['prReview.getPRDetails'] = (input) => {
      if (fail) {
        throw new Error('gh is offline');
      }
      return prDetails(numberOf(input));
    };
    render();
    await waitForCheck(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('gh is offline')
    );
    fail = false;
    act(() => button('Retry')?.click());
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
  });

  it('keeps loaded details on screen with Retry when a refresh fails', async () => {
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    let fail = true;
    respond['prReview.getPRDetails'] = (input) => {
      if (fail) {
        throw new Error('gh rate limited');
      }
      return { ...prDetails(numberOf(input)), title: 'PR 1 refreshed' };
    };
    await act(() => queryClient.refetchQueries({ queryKey: [['prReview', 'getPRDetails']] }));
    await waitForCheck(() =>
      expect(container.textContent).toContain("Couldn't refresh pull request")
    );
    expect(container.textContent).toContain('gh rate limited');
    expect(heading()).toBe('PR 1 details');
    fail = false;
    act(() => button('Retry')?.click());
    await waitForCheck(() => expect(heading()).toBe('PR 1 refreshed'));
    expect(container.textContent).not.toContain("Couldn't refresh pull request");
  });

  it('shows loaded details in the list rows', async () => {
    respond['prReview.getPRDetails'] = (input) => ({
      ...prDetails(numberOf(input)),
      comments: [
        {
          id: 'c1',
          author: { login: 'bob' },
          body: 'Looks good',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          url: 'https://github.com/org/repo/pull/1#issuecomment-1',
        },
      ],
    });
    render();
    await waitForCheck(() => expect(row(1)?.textContent).toContain('1 comments'));
    expect(row(2)?.textContent).not.toContain('comments');
  });
});

describe('ReviewDashboard diff', () => {
  it('loads the diff when the Diff tab opens, once per PR', async () => {
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    expect(requestsFor('prReview.getDiff')).toEqual([]);
    press('d');
    await waitForCheck(() => expect(fileNames()).toEqual(['file-1.ts']));
    press('i');
    press('d');
    expect(fileNames()).toEqual(['file-1.ts']);
    expect(requestsFor('prReview.getDiff')).toEqual([{ repo: 'org/repo', number: 1 }]);

    // Another PR opens on Info and does not load its diff until asked.
    act(() => row(2)?.click());
    await waitForCheck(() => expect(heading()).toBe('PR 2 details'));
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Info');
    expect(requestsFor('prReview.getDiff')).toHaveLength(1);
  });

  it('shows a failed diff with Retry and does not fetch it again on its own', async () => {
    let fail = true;
    respond['prReview.getDiff'] = (input) => {
      if (fail) {
        throw new Error('diff too large');
      }
      return { diff: diffFor(numberOf(input)) };
    };
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    press('d');
    await waitForCheck(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('diff too large')
    );
    await settle();
    expect(requestsFor('prReview.getDiff')).toHaveLength(1);
    fail = false;
    act(() => button('Retry')?.click());
    await waitForCheck(() => expect(fileNames()).toEqual(['file-1.ts']));
    expect(requestsFor('prReview.getDiff')).toHaveLength(2);
  });
});

describe('ReviewDashboard approval', () => {
  it('shows the approval at once and confirms it', async () => {
    const response = deferred<{ success: boolean }>();
    respond['prReview.submitReview'] = () => response.promise;
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    const listRequests = requestsFor('prReview.listReviewRequests').length;
    act(() => approveButton()?.click());
    await waitForCheck(() => expect(row(1)?.textContent).toContain('Approved'));
    expect(approveButton()?.textContent).toBe('Approving…');
    expect(requestsFor('prReview.submitReview')).toEqual([
      { repo: 'org/repo', number: 1, action: 'approve' },
    ]);

    await act(async () => response.resolve({ success: true }));
    await waitForCheck(() => expect(approveButton()?.textContent).toBe('Approved'));
    expect(approveButton()?.disabled).toBe(true);
    expect(toasts.success).toHaveBeenCalledWith('PR approved');
    await waitForCheck(() =>
      expect(requestsFor('prReview.listReviewRequests').length).toBeGreaterThan(listRequests)
    );
  });

  it('rolls the approval back when GitHub rejects it', async () => {
    const response = deferred();
    respond['prReview.submitReview'] = async () => {
      await response.promise;
      throw new Error('review rejected');
    };
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    act(() => approveButton()?.click());
    await waitForCheck(() => expect(row(1)?.textContent).toContain('Approved'));
    await act(async () => response.resolve());
    await waitForCheck(() =>
      expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't approve PR.",
        // The app's Toaster adds its error defaults to the options.
        expect.objectContaining({ description: 'review rejected' })
      )
    );
    await waitForCheck(() => expect(approveButton()?.textContent).toBe('Approve⇧A'));
    expect(row(1)?.textContent).toContain('Review');
    expect(row(1)?.textContent).not.toContain('Approved');
  });

  it('marks the approved PR, not the one selected when the approval lands', async () => {
    const response = deferred<{ success: boolean }>();
    respond['prReview.submitReview'] = () => response.promise;
    render();
    await waitForCheck(() => expect(heading()).toBe('PR 1 details'));
    act(() => approveButton()?.click());
    act(() => row(2)?.click());
    await waitForCheck(() => expect(heading()).toBe('PR 2 details'));
    await act(async () => response.resolve({ success: true }));
    await waitForCheck(() => expect(toasts.success).toHaveBeenCalled());
    expect(row(1)?.textContent).toContain('Approved');
    expect(row(2)?.textContent).not.toContain('Approved');
    expect(approveButton()?.textContent).toBe('Approve⇧A');
  });

  it('ignores repeated approve shortcuts while a submission is pending', async () => {
    const response = deferred<{ success: boolean }>();
    respond['prReview.submitReview'] = () => response.promise;
    render();
    await waitForCheck(() => expect(row(1)).toBeDefined());
    press('A', { shiftKey: true });
    await waitForCheck(() => expect(requestsFor('prReview.submitReview')).toHaveLength(1));
    press('j');
    press('A', { shiftKey: true });
    await act(async () => response.resolve({ success: true }));
    await waitForCheck(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    expect(requestsFor('prReview.submitReview')).toHaveLength(1);
  });

  it('stays quiet when an approval settles after the dashboard closes', async () => {
    const response = deferred<{ success: boolean }>();
    respond['prReview.submitReview'] = () => response.promise;
    render();
    await waitForCheck(() => expect(row(1)).toBeDefined());
    press('A', { shiftKey: true });
    await waitForCheck(() => expect(requestsFor('prReview.submitReview')).toHaveLength(1));
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => response.resolve({ success: true }));
    await waitForCheck(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .every((mutation) => mutation.state.status === 'success')
      ).toBe(true)
    );
    expect(toasts.success).not.toHaveBeenCalled();
  });
});

describe('ReviewDashboard selection', () => {
  it('keeps cached reviews non-actionable while GitHub CLI is unauthenticated', async () => {
    respond['prReview.listReviewRequests'] = () => ({
      prs,
      health: { isInstalled: true, isAuthenticated: false },
      error: null,
    });
    render();
    await waitForCheck(() => expect(container.textContent).toContain('GitHub CLI must be'));
    press('A', { shiftKey: true });
    await settle();
    expect(requestsFor('prReview.getPRDetails')).toEqual([]);
    expect(requestsFor('prReview.submitReview')).toEqual([]);
  });

  it('lists only reviews for the project repository and ignores foreign deep links', async () => {
    prs = [reviewRequest(1, 'foreign/repo'), reviewRequest(2)];
    render('?repo=foreign/repo&pr=1');
    await waitForCheck(() => expect(rows()).toHaveLength(1));
    expect(selectedTitle()).toBe('PR 2');
    await waitForCheck(() => expect(heading()).toBe('PR 2 details'));
    expect(requestsFor('prReview.getPRDetails')).toEqual([{ repo: 'org/repo', number: 2 }]);
  });

  it('applies a case-insensitive deep link once without overriding later selection', async () => {
    render('?repo=ORG/REPO&pr=2');
    await waitForCheck(() => expect(selectedTitle()).toBe('PR 2'));
    // The linked PR is the first selection: the first row's details are never fetched.
    await waitForCheck(() => expect(heading()).toBe('PR 2 details'));
    expect(requestsFor('prReview.getPRDetails')).toEqual([{ repo: 'org/repo', number: 2 }]);
    act(() => row(1)?.click());
    await refreshList([reviewRequest(1), reviewRequest(2)]);
    expect(selectedTitle()).toBe('PR 1');
  });

  it('selects a deep-link target when it appears in a later refresh', async () => {
    prs = [reviewRequest(1)];
    render('?repo=org/repo&pr=2');
    await waitForCheck(() => expect(rows()).toHaveLength(1));
    await refreshList([reviewRequest(1), reviewRequest(2)]);
    await waitForCheck(() => expect(selectedTitle()).toBe('PR 2'));
  });

  it.each(['row', 'keyboard'])(
    'keeps a manual %s selection when the deep-link target arrives later',
    async (method) => {
      prs = [reviewRequest(1), reviewRequest(3)];
      render('?repo=org/repo&pr=2');
      await waitForCheck(() => expect(rows()).toHaveLength(2));
      if (method === 'row') {
        act(() => row(3)?.click());
      } else {
        press('j');
      }
      await refreshList([reviewRequest(1), reviewRequest(3), reviewRequest(2)]);
      expect(selectedTitle()).toBe('PR 3');
    }
  );

  it('steps from the visible selection after the review list shrinks', async () => {
    prs = [1, 2, 3, 4].map((number) => reviewRequest(number));
    render();
    await waitForCheck(() => expect(rows()).toHaveLength(4));
    act(() => row(4)?.click());
    await refreshList([reviewRequest(1), reviewRequest(2)]);
    expect(selectedTitle()).toBe('PR 2');
    press('k');
    expect(selectedTitle()).toBe('PR 1');
  });

  it('stops at the ends of the list', async () => {
    render();
    await waitForCheck(() => expect(rows()).toHaveLength(2));
    press('k');
    expect(selectedTitle()).toBe('PR 1');
    press('j');
    press('j');
    expect(selectedTitle()).toBe('PR 2');
  });

  it('keeps the selection valid when keyboard navigation precedes the first reviews', async () => {
    prs = [];
    render();
    await waitForCheck(() => expect(container.textContent).toContain('No review requests'));
    press('j');
    await refreshList([reviewRequest(1)]);
    expect(selectedTitle()).toBe('PR 1');
  });

  it('does not accept numeric-prefix PR links', async () => {
    render('?repo=org/repo&pr=2suffix');
    await waitForCheck(() => expect(rows()).toHaveLength(2));
    await settle();
    expect(selectedTitle()).toBe('PR 1');
  });

  it('opens the selected PR in a sheet on a phone', async () => {
    mobile = true;
    render();
    await waitForCheck(() => expect(rows()).toHaveLength(2));
    expect(document.body.textContent).not.toContain('PR 2 details');
    act(() => row(2)?.click());
    await waitForCheck(() => expect(document.body.textContent).toContain('PR 2 details'));
  });
});

describe('ReviewDashboard load error', () => {
  const isForced = (input: unknown) =>
    z.object({ forceRefresh: z.boolean().optional() }).parse(input).forceRefresh === true;
  const retryButton = () =>
    container.querySelector<HTMLButtonElement>('[role="alert"] button') ?? undefined;

  it('shows Retry as pending until the forced refresh settles', async () => {
    const forced = deferred();
    respond['prReview.listReviewRequests'] = async (input) => {
      if (!isForced(input)) {
        throw new Error('gh: HTTP 502');
      }
      await forced.promise;
      return { prs, health: { isInstalled: true, isAuthenticated: true }, error: null };
    };
    render();
    await waitForCheck(() => expect(retryButton()?.textContent).toBe('Retry'));
    expect(retryButton()?.disabled).toBe(false);

    act(() => retryButton()?.click());
    await waitForCheck(() => expect(retryButton()?.textContent).toBe('Retrying…'));
    expect(retryButton()?.disabled).toBe(true);
    expect(retryButton()?.getAttribute('aria-busy')).toBe('true');
    act(() => retryButton()?.click());
    expect(requestsFor('prReview.listReviewRequests')).toEqual([
      { projectId: PROJECT.id },
      { projectId: PROJECT.id, forceRefresh: true },
    ]);

    await act(async () => forced.resolve());
    await waitForCheck(() => expect(rows()).toHaveLength(2));
  });

  it('enables Retry again when GitHub still reports an error', async () => {
    const forced = deferred();
    respond['prReview.listReviewRequests'] = async (input) => {
      if (isForced(input)) {
        await forced.promise;
      }
      return { prs: [], health: null, error: 'gh: HTTP 502' };
    };
    render();
    await waitForCheck(() => expect(retryButton()?.textContent).toBe('Retry'));
    act(() => retryButton()?.click());
    await waitForCheck(() => expect(retryButton()?.disabled).toBe(true));

    await act(async () => forced.resolve());
    await waitForCheck(() => expect(retryButton()?.textContent).toBe('Retry'));
    expect(retryButton()?.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('gh: HTTP 502');
  });
});
