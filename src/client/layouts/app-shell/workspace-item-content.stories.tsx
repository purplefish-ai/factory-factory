import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { WorkspaceItemContent } from './workspace-item-content';

const pr: WorkspacePullRequest = {
  id: 'pr-2589',
  url: 'https://github.com/purplefish-ai/factory-factory/pull/2589',
  number: 2589,
  title: 'Warn when the model is not in the catalog',
  headRefName: 'purplefish-ai/when-model-not-catalog-probably-warn',
  baseRefName: 'main',
  state: 'OPEN',
  reviewState: null,
  ciStatus: 'PENDING',
  hasMergeConflict: false,
  syncedAt: null,
};

const meta = {
  title: 'Navigation/WorkspaceItemContent',
  component: WorkspaceItemContent,
  args: {
    workspace: {
      ...createOptimisticWorkspaceSummary({
        id: 'workspace-pr-layout',
        projectId: 'project',
        name: 'when-model-not-catalog-probably-warn',
        ratchetEnabled: false,
      }),
      branchName: pr.headRefName,
      gitStats: { total: 317, additions: 317, deletions: 0, hasUncommitted: false },
      prs: [pr],
      isWorking: false,
      kanbanColumn: 'WORKING',
      statusReason: {
        code: 'WAITING_FOR_CI',
        label: 'Waiting for CI',
        tone: 'waiting',
        needsUser: false,
      },
    },
  },
  decorators: [
    (Story) => (
      <div data-testid="workspace-item-container" className="w-[300px] max-w-full border p-2">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WorkspaceItemContent>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ConversationSummary: Story = {
  args: {
    workspace: {
      ...meta.args.workspace,
      name: 'Clearer workspace names and summaries',
      conversationSummary: {
        title: 'Clearer workspace names and summaries',
        branch: 'workspace-discoverability',
        summary:
          'Tested a small model on this conversation. Summary wording needs refinement before implementation.',
        sidebarSummary: 'Evaluating conversation summaries',
        generatedAt: '2026-10-31T12:00:00.000Z',
        sourceSessionId: 's',
        sourceMessageId: 'm',
      },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/Waiting for CI/)).toBeVisible();
    await expect(
      within(canvasElement).getByText('Evaluating conversation summaries')
    ).toBeVisible();
  },
};

export const PullRequestWithChangeCounts: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const containerBounds = canvas.getByTestId('workspace-item-container').getBoundingClientRect();
    const additions = canvas.getByText('+317').getBoundingClientRect();
    const deletions = canvas.getByText('-0').getBoundingClientRect();
    const trigger = canvas.getByRole('button', { name: /^Pull requests: / });
    const triggerBounds = trigger.getBoundingClientRect();
    const title = canvas.getByText(meta.args.workspace.name).getBoundingClientRect();
    await expect(title.right).toBeLessThan(triggerBounds.left);
    const detail = canvas.getByText('Waiting for CI').getBoundingClientRect();
    await expect(detail.right).toBeLessThan(additions.left);
    await expect(detail.top).toBeGreaterThanOrEqual(title.bottom);
    await expect(additions.right).toBeLessThan(deletions.left);
    await expect(deletions.right).toBeLessThanOrEqual(containerBounds.right);
    await expect(triggerBounds.right).toBeLessThanOrEqual(containerBounds.right);
    await userEvent.click(trigger);
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu');
    await waitFor(async () => {
      await expect(menu).toBeVisible();
    });
  },
};

export const MultiplePullRequests: Story = {
  args: {
    workspace: {
      ...meta.args.workspace,
      prs: [pr, { ...pr, id: 'pr-2590', number: 2590, url: pr.url.replace('2589', '2590') }],
    },
  },
};

export const LegacyPullRequest: Story = {
  args: {
    workspace: {
      ...meta.args.workspace,
      prs: [],
      prNumber: 2589,
      prState: 'OPEN',
      prUrl: pr.url,
    },
  },
};

/** The issue link and PR menu share the right side of the title line. */
export const IssueAndPullRequest: Story = {
  args: {
    workspace: {
      ...meta.args.workspace,
      githubIssueNumber: 2581,
      githubIssueUrl: 'https://github.com/purplefish-ai/factory-factory/issues/2581',
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const issue = canvas.getByRole('link', { name: 'Open issue #2581' });
    await expect(issue).toHaveAttribute(
      'href',
      'https://github.com/purplefish-ai/factory-factory/issues/2581'
    );
    await expect(issue).toHaveAttribute('rel', 'noopener noreferrer');
    const trigger = canvas.getByRole('button', { name: /^Pull requests: / });
    await expect(issue.getBoundingClientRect().right).toBeLessThan(
      trigger.getBoundingClientRect().left
    );
    await expect(trigger.getBoundingClientRect().right).toBeLessThanOrEqual(
      canvas.getByTestId('workspace-item-container').getBoundingClientRect().right
    );
  },
};

/** As a sidebar row, the name is the link that covers the row. */
export const RowLink: Story = {
  args: { to: '/projects/factory/workspaces/workspace-pr-layout', isCurrent: true },
  decorators: [
    (Story) => (
      <div className="relative">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = canvas.getByRole('link', { name: 'when-model-not-catalog-probably-warn' });
    await expect(row).toHaveAttribute('aria-current', 'page');
    await expect(row.querySelector('a, button')).toBeNull();
  },
};

export const AgentOrigin: Story = {
  args: { workspace: { ...meta.args.workspace, creationSource: 'PERIODIC_TASK' } },
};

export const PullRequestWithChangeCountsDark: typeof PullRequestWithChangeCounts = {
  ...PullRequestWithChangeCounts,
  globals: { theme: 'dark' },
};

export const UnreadInbox: Story = {
  args: { unreadCount: 3 },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('img', { name: '3 unread inbox messages' })
    ).toBeVisible();
  },
};

export const UnreadInboxDark: Story = { ...UnreadInbox, globals: { theme: 'dark' } };
export const UnreadInboxPhone: Story = {
  ...UnreadInbox,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
