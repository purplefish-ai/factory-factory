import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import {
  IssueRefreshRecoveryFixture,
  exerciseIssueRefreshRecovery,
} from '@/client/components/project-issues-recovery.story-fixtures';
import { STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import { IssueProvider, ProjectKind } from '@/shared/core/enums';
import { KanbanBoard } from './kanban-board';
import { handlers, kanbanBoardMeta, workspaces } from './kanban-board.provider.story-fixtures';
import { KanbanProvider } from './kanban-context';

const meta = {
  ...kanbanBoardMeta,
  title: 'Board/KanbanBoardWithData',
} satisfies Meta<typeof KanbanBoard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const IssuesDisconnected: Story = {
  parameters: {
    trpc: {
      handlers: {
        ...handlers,
        'github.listIssuesForProject': () => ({
          issues: [],
          error: 'Project is not linked to a GitHub repository',
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText('Connect an issue provider to see assigned issues')
    ).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Project settings' })).toHaveAttribute(
      'href',
      '/admin/project?project=demo'
    );
  },
};

export const IssuesError: Story = {
  parameters: {
    trpc: {
      handlers: {
        ...handlers,
        'github.listIssuesForProject': () => ({ issues: [], error: 'GitHub is unavailable' }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(canvas.getByText('Add authentication')).toBeVisible();
  },
};

export const IssuesLoading: Story = {
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole('status', { name: 'Loading issues' })
    ).toBeVisible();
  },
  parameters: {
    trpc: { handlers: { ...handlers, 'github.listIssuesForProject': () => STORY_TRPC_PENDING } },
  },
};

export const NoAssignedIssues: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('No assigned issues')).toBeVisible();
  },
  parameters: {
    trpc: {
      handlers: { ...handlers, 'github.listIssuesForProject': () => ({ issues: [], error: null }) },
    },
  },
};

export const IssuesRefreshRecovery: Story = {
  // The same project as the meta decorator's header controls.
  render: (_args, { id }) => (
    <IssueRefreshRecoveryFixture
      projectId={`proj-${id}`}
      handlers={{ 'workspace.listForProject': () => ({ workspaces, reviewCount: 0 }) }}
    >
      <KanbanProvider
        projectId={`proj-${id}`}
        projectSlug="demo"
        issueProvider={IssueProvider.GITHUB}
      >
        <div className="h-[640px] p-4">
          <KanbanBoard />
        </div>
      </KanbanProvider>
    </IssueRefreshRecoveryFixture>
  ),
  play: async ({ canvasElement }) => exerciseIssueRefreshRecovery(canvasElement),
};

/** The Chief of Staff board has no issue tracker: Todo only starts workspaces and explains the project. */
export const ChiefOfStaffBoard: Story = {
  render: (_args, { id }) => (
    <KanbanProvider
      projectId={`proj-${id}`}
      projectSlug="chief-of-staff"
      issueProvider={IssueProvider.GITHUB}
      projectKind={ProjectKind.CHIEF_OF_STAFF}
    >
      <div className="h-[640px] p-4">
        <KanbanBoard />
      </div>
    </KanbanProvider>
  ),
  parameters: {
    trpc: {
      handlers: {
        ...handlers,
        'github.listIssuesForProject': () => {
          throw new Error('The Chief of Staff board must not load issues');
        },
        'linear.listIssuesForProject': () => {
          throw new Error('The Chief of Staff board must not load issues');
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Your Chief of Staff')).toBeVisible();
    await expect(canvas.queryByText(/My GitHub Issues/)).toBeNull();
    await expect(canvas.queryByText('Connect an issue provider to see assigned issues')).toBeNull();
    await expect(canvas.getAllByRole('button', { name: 'New workspace' })[0]).toBeVisible();
  },
};

export const ChiefOfStaffBoardPhone: Story = {
  ...ChiefOfStaffBoard,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
