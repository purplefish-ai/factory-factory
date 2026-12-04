import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { setPendingWorkspace } from '@/client/data/pending-workspace';
import { AppLayout } from '@/client/layouts/app-shell/resizable-layout';
import { PendingWorkspace } from './pending-workspace';

const project = { id: 'project-id', slug: 'project', name: 'Factory Factory' };

const meta = {
  title: 'Workspace/PendingWorkspace',
  component: PendingWorkspace,
  args: { id: 'optimistic-story', slug: project.slug },
  parameters: {
    layout: 'fullscreen',
    trpc: {
      handlers: {
        'project.list': () => [project],
        'project.getBySlug': () => project,
      },
    },
  },
  decorators: [
    (Story) => (
      <AppLayout className="h-dvh">
        <Story />
      </AppLayout>
    ),
  ],
} satisfies Meta<typeof PendingWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Creating: Story = {
  args: { id: 'optimistic-story-creating' },
  beforeEach: () => {
    setPendingWorkspace('optimistic-story-creating', { status: 'creating', name: 'Fix login' });
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const breadcrumb = within(canvas.getByRole('navigation', { name: 'Breadcrumb' }));
    await expect(breadcrumb.getByText('Fix login')).toBeVisible();
    await expect(
      await breadcrumb.findByRole('button', { name: 'Open project menu: Factory Factory' })
    ).toBeVisible();
    const main = within(canvas.getByRole('main'));
    await expect(main.getByRole('status')).toHaveTextContent('Creating Fix login');
  },
};

export const Failed: Story = {
  args: { id: 'optimistic-story-failed' },
  beforeEach: () => {
    setPendingWorkspace('optimistic-story-failed', {
      status: 'failed',
      message: "Couldn't create workspace. Claude CLI is unavailable.",
    });
  },
  play: async ({ canvasElement }) => {
    const main = within(within(canvasElement).getByRole('main'));
    await expect(main.getByRole('alert')).toHaveTextContent('Claude CLI is unavailable');
    await expect(main.getByRole('link', { name: 'Return to workspace form' })).toHaveAttribute(
      'href',
      '/projects/project/workspaces?new=1'
    );
  },
};

export const AfterReload: Story = {};
