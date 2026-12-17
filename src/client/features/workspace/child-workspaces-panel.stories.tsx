import type { Meta, StoryObj } from '@storybook/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { type ReactNode, useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { ChildWorkspacesPanel } from './child-workspaces-panel';

const projectFilters = z.object({ isArchived: z.boolean().optional() }).optional();
const projects = [
  { id: 'active', name: 'Active project', isArchived: false },
  { id: 'archived', name: 'Archived project', isArchived: true },
];

const statusChildren = ['READY', 'PROVISIONING', 'FAILED'].map((status, index) => ({
  id: `child-${index}`,
  name: `${status.toLowerCase()} workspace`,
  status,
  projectSlug: 'project',
  projectName: 'Project',
  kanbanColumn: null,
  agentStatus: { label: 'Idle', isWorking: false, needsUser: false },
  prs: [],
  reviews: {},
}));

const reviewChildren = [
  {
    id: 'child-api',
    name: 'api-refactor',
    status: 'READY',
    projectSlug: 'project',
    projectName: 'Project',
    kanbanColumn: 'WORKING',
    agentStatus: { label: 'Working', isWorking: true, needsUser: false },
    prs: [
      { id: 'pr-412', number: 412, url: 'https://github.com/o/r/pull/412', state: 'OPEN' },
      { id: 'pr-418', number: 418, url: 'https://github.com/o/r/pull/418', state: 'OPEN' },
      { id: 'pr-420', number: 420, url: 'https://github.com/o/r/pull/420', state: 'OPEN' },
    ],
    reviews: {
      'pr-412': { state: 'running' },
      'pr-418': { state: 'queued', position: 2 },
      'pr-420': {
        state: 'done',
        result: 'reviewed',
        finishedAt: new Date(Date.now() - 14 * 60_000).toISOString(),
        blocking: 1,
        suggestions: 2,
        nits: 0,
        posted: true,
        message: null,
      },
    },
  },
  {
    id: 'child-docs',
    name: 'docs-only',
    status: 'READY',
    projectSlug: 'project',
    projectName: 'Project',
    kanbanColumn: 'DONE',
    agentStatus: { label: 'Idle', isWorking: false, needsUser: false },
    prs: [{ id: 'pr-9', number: 9, url: 'https://github.com/o/r/pull/9', state: 'OPEN' }],
    reviews: {
      'pr-9': {
        state: 'done',
        result: 'failed',
        finishedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
        blocking: 0,
        suggestions: 0,
        nits: 0,
        posted: false,
        message: 'The reviewer produced no output',
      },
    },
  },
];

const storySettings = {
  reviewerSessionProvider: 'CODEX',
  reviewerClaudeModel: null,
  reviewerCodexModel: 'gpt-5.1',
  postReviewToGitHub: true,
  maxConcurrentChildReviews: 3,
};

function getStoryData(path: string, input: unknown, childStatuses: boolean, reviews: boolean) {
  if (path === 'userSettings.get') {
    return storySettings;
  }
  if (path !== 'project.list') {
    if (reviews) {
      return reviewChildren;
    }
    return childStatuses ? statusChildren : [];
  }
  const filter = projectFilters.parse(input);
  return projects.filter(
    (project) => filter?.isArchived === undefined || project.isArchived === filter.isArchived
  );
}

function StoryProvider({
  children,
  failChildren = false,
  childStatuses = false,
  reviews = false,
}: {
  children: ReactNode;
  failChildren?: boolean;
  childStatuses?: boolean;
  reviews?: boolean;
}) {
  const [failed] = useState({ value: false });
  const shouldFailChildren = (path: string) =>
    failChildren && path === 'workspace.listChildren' && !failed.value;
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      })
  );
  const [client] = useState(() =>
    trpc.createClient({
      links: [
        () =>
          ({ op }) =>
            observable((observer) => {
              if (shouldFailChildren(op.path)) {
                failed.value = true;
                observer.error(new TRPCClientError('Offline'));
                return;
              }
              const data = getStoryData(op.path, op.input, childStatuses, reviews);
              observer.next({ result: { data } });
              observer.complete();
            }),
      ],
    })
  );
  return (
    <trpc.Provider client={client} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  );
}

const meta = {
  title: 'Workspace/ChildWorkspacesPanel',
  component: ChildWorkspacesPanel,
  parameters: { layout: 'centered' },
  decorators: [
    (Story, context) => (
      <StoryProvider
        failChildren={context.parameters.failChildren === true}
        childStatuses={context.parameters.childStatuses === true}
        reviews={context.parameters.reviews === true}
      >
        <div className="h-80 w-[420px] max-w-[calc(100vw-2rem)]">
          <Story />
        </div>
      </StoryProvider>
    ),
  ],
  args: { workspaceId: 'parent-1' },
} satisfies Meta<typeof ChildWorkspacesPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ActiveProjectPicker: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The empty state has a text button with the same name; only the header button carries the label.
    await userEvent.click(canvas.getByLabelText('New child workspace'));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('combobox'));
    await expect(await body.findByRole('option', { name: 'Active project' })).toBeVisible();
    await expect(body.queryByRole('option', { name: 'Archived project' })).toBeNull();
  },
};

/** With no children, the empty state offers the creation action. */
export const Empty: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('No child workspaces yet')).toBeVisible();
    // The header's icon button shares the name; click the labeled empty-state action.
    await userEvent.click(canvas.getByText('New child workspace', { selector: 'button' }));
    await expect(await within(canvasElement.ownerDocument.body).findByRole('dialog')).toBeVisible();
  },
};

export const EmptyDark: Story = {
  globals: { theme: 'dark' },
};

export const ActiveProjectPickerDark: typeof ActiveProjectPicker = {
  ...ActiveProjectPicker,
  globals: { theme: 'dark' },
};

export const RecoverableError: Story = {
  parameters: { failChildren: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Offline');
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(await canvas.findByText('No child workspaces yet')).toBeVisible();
    await expect(canvas.queryByRole('alert')).toBeNull();
  },
};
export const RecoverableErrorDark: Story = { ...RecoverableError, globals: { theme: 'dark' } };
export const RecoverableErrorPhone: Story = {
  ...RecoverableError,
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async (context) => {
    await RecoverableError.play?.(context);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};

export const StatusShapes: Story = {
  parameters: { childStatuses: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const name of ['ready', 'provisioning', 'failed']) {
      const indicator = await canvas.findByRole('img', { name });
      await expect(indicator.querySelector('svg')).not.toBeNull();
    }
  },
};

/** Agent activity stays apart from per-PR review lines; the header tallies reviews. */
export const WithReviews: Story = {
  parameters: { reviews: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('#412 reviewing')).toBeVisible();
    await expect(canvas.getByText('#418 queued, 2nd in line')).toBeVisible();
    await expect(canvas.getByText(/#420 reviewed .* 1 blocking, 2 suggestions/)).toBeVisible();
    await expect(canvas.getByText(/#9 review failed .* produced no output/)).toBeVisible();
    await expect(canvas.getByText('reviews: 1 running, 1 queued')).toBeVisible();
  },
};

export const WithReviewsDark: Story = {
  ...WithReviews,
  globals: { theme: 'dark' },
};

/** The header button asks before queueing a review of every open PR. */
export const ReviewChildrenConfirmation: Story = {
  parameters: { reviews: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByLabelText('Review children'));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole('alertdialog');
    await expect(dialog).toHaveTextContent('Review 4 open PRs across 2 child workspaces?');
    await expect(dialog).toHaveTextContent('Codex · gpt-5.1');
    await expect(dialog).toHaveTextContent('3 at a time');
  },
};
