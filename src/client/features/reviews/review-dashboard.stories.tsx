import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import type { PRWithFullDetails } from '@/shared/github-types';
import { type PRDetailTab, PRDetailPanel } from './pr-detail-panel';
import { ReviewDashboard } from './review-dashboard';
import {
  ReviewDashboardSkeleton,
  ReviewDashboardView,
  type ReviewDashboardViewProps,
  ReviewsEmptyState,
} from './review-dashboard-view';
import { ReviewRouteState } from './review-route-state';
import { type ReviewRequest, reviewKey } from './types';

const CREATED_AT = '2026-11-30T09:00:00Z';

function reviewRequest(number: number, title: string): ReviewRequest {
  return {
    number,
    title,
    url: `https://github.com/acme/app/pull/${number}`,
    author: { login: 'jordan' },
    repository: { nameWithOwner: 'acme/app' },
    createdAt: CREATED_AT,
    isDraft: number === 412,
    reviewDecision: number === 409 ? 'APPROVED' : 'REVIEW_REQUIRED',
    additions: number * 2,
    deletions: number,
    changedFiles: 4,
  };
}

const requests = [
  reviewRequest(418, 'Add retry budget to the sync worker'),
  reviewRequest(412, 'Draft: move billing settings into their own page'),
  reviewRequest(409, 'Fix stale cache after archiving a workspace'),
];

function details(pr: ReviewRequest): PRWithFullDetails {
  return {
    ...pr,
    repository: { name: 'app', nameWithOwner: pr.repository.nameWithOwner },
    updatedAt: CREATED_AT,
    state: 'OPEN',
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'Build', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'Test', status: 'IN_PROGRESS', conclusion: null },
    ],
    reviews: [],
    comments: [],
    labels: [
      { name: 'backend', color: '1d2125' },
      { name: 'needs-review', color: 'fbca04' },
    ],
    headRefName: `feature/${pr.number}`,
    baseRefName: 'main',
    mergeStateStatus: 'CLEAN',
  };
}

const loadedDetails = new Map([[reviewKey(requests[0]!), details(requests[0]!)]]);

const diff = `diff --git a/src/sync/worker.ts b/src/sync/worker.ts
@@ -10,3 +10,5 @@
 export async function sync() {
-  await pull();
+  await withRetryBudget(pull, { attempts: 3 });
+  await push();
 }`;

/** The selected PR's panel, holding its tab as the dashboard's detail container does. */
function StoryDetail({ pr }: { pr: PRWithFullDetails }) {
  const [activeTab, setActiveTab] = useState<PRDetailTab>('info');
  return (
    <PRDetailPanel
      pr={pr}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      diff={diff}
      diffLoading={false}
      onRetryDiff={fn()}
      onOpenGitHub={fn()}
      onApprove={fn()}
    />
  );
}

function DashboardStory(props: Omit<ReviewDashboardViewProps, 'selectedIndex' | 'onSelect'>) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [open, setOpen] = useState(props.mobileDetailsOpen ?? false);
  const selected = props.prs[selectedIndex];
  return (
    <ReviewDashboardView
      {...props}
      selectedIndex={selectedIndex}
      onSelect={(index) => {
        setSelectedIndex(index);
        setOpen(true);
      }}
      mobileDetailsOpen={open}
      onMobileDetailsOpenChange={setOpen}
      detail={selected ? <StoryDetail pr={details(selected)} /> : null}
    />
  );
}

const meta = {
  title: 'Reviews/ReviewDashboard',
  component: DashboardStory,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="h-[640px]">
        <Story />
      </div>
    ),
  ],
  args: {
    prs: requests,
    details: loadedDetails,
    isMobile: false,
    detail: null,
  },
} satisfies Meta<typeof DashboardStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Rows show the review request until the PR's details load, then the details. */
export const Default: Story = {};

export const DefaultDark: Story = { globals: { theme: 'dark' } };

export const Phone: Story = {
  args: { isMobile: true },
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const PhoneDetailOpen: Story = {
  args: { isMobile: true, mobileDetailsOpen: true },
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const Loading: Story = {
  render: () => <ReviewDashboardSkeleton isMobile={false} />,
};

export const Empty: Story = {
  render: () => <ReviewsEmptyState onRefresh={fn()} />,
};

/** The review list failed to load: a danger callout with Retry in place of the list. */
export const LoadError: Story = {
  render: () => (
    <ReviewRouteState
      error="GitHub CLI must be installed and authenticated to load reviews"
      onRetry={fn()}
    />
  ),
  play: async ({ canvasElement }) => {
    const alert = await within(canvasElement).findByRole('alert');
    await expect(alert).toHaveTextContent('GitHub CLI must be installed');
    await expect(within(alert).getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};

/** Retry stays disabled with a spinner until the forced refresh settles. */
export const LoadErrorRetrying: Story = {
  render: () => (
    <ReviewRouteState
      error="GitHub CLI must be installed and authenticated to load reviews"
      onRetry={fn()}
      isRetrying
    />
  ),
  play: async ({ canvasElement }) => {
    const alert = await within(canvasElement).findByRole('alert');
    const retrying = within(alert).getByRole('button', { name: 'Retrying…' });
    await expect(retrying).toBeDisabled();
    await expect(retrying).toHaveAttribute('aria-busy', 'true');
  },
};

export const EmptyRefreshing: Story = {
  render: () => <ReviewsEmptyState onRefresh={fn()} isRefreshing />,
  play: async ({ canvasElement }) => {
    const refreshing = await within(canvasElement).findByRole('button', { name: 'Refreshing…' });
    await expect(refreshing).toBeDisabled();
  },
};

const project = { id: 'acme-id', githubOwner: 'acme', githubRepo: 'app' };
const reviewHandlers = {
  'prReview.listReviewRequests': () => ({
    prs: requests,
    health: { isInstalled: true, isAuthenticated: true },
    error: null,
  }),
  'prReview.getPRDetails': (input: unknown) => {
    const match = requests.find(
      (pr) =>
        typeof input === 'object' &&
        input !== null &&
        'number' in input &&
        pr.number === input.number
    );
    return match ? details(match) : STORY_TRPC_PENDING;
  },
  'prReview.getDiff': () => ({ diff }),
};

/** The connected dashboard: details load for the selected PR, the diff when its tab opens. */
export const Connected: Story = {
  render: () => <ReviewDashboard project={project} />,
  parameters: { trpc: { handlers: reviewHandlers } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole('heading', { name: 'Add retry budget to the sync worker' })
    ).toBeVisible();
    await userEvent.click(canvas.getByRole('tab', { name: 'Diff' }));
    await expect(await canvas.findByText('src/sync/worker.ts')).toBeVisible();
  },
};

export const ConnectedDetailsError: Story = {
  render: () => <ReviewDashboard project={project} />,
  parameters: {
    trpc: {
      handlers: {
        ...reviewHandlers,
        'prReview.getPRDetails': () => {
          throw new Error('gh: HTTP 502');
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('gh: HTTP 502');
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};

/** The list failed; Retry forces a fresh search and shows it running until it answers. */
export const ConnectedLoadErrorRetrying: Story = {
  render: () => <ReviewDashboard project={project} />,
  parameters: {
    trpc: {
      handlers: {
        ...reviewHandlers,
        'prReview.listReviewRequests': (input: unknown) => {
          if (typeof input === 'object' && input !== null && 'forceRefresh' in input) {
            return STORY_TRPC_PENDING;
          }
          throw new Error('gh: HTTP 502');
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('gh: HTTP 502');
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    const retrying = await canvas.findByRole('button', { name: 'Retrying…' });
    await expect(retrying).toBeDisabled();
    await expect(retrying).toHaveAttribute('aria-busy', 'true');
  },
};
