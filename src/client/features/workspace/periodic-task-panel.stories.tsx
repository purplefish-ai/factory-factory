import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { PeriodicTaskPanel } from './periodic-task-panel';

const task = {
  id: 'agent-1',
  projectId: 'owner',
  name: 'Review changes',
  prompt: 'Review the open pull requests and summarize anything that needs attention.',
  cadence: 'DAILY',
  scheduledTime: '09:00',
  timezone: 'America/New_York',
  isEnabled: true,
  lastRunAt: new Date('2026-01-12T14:00:00Z'),
  nextRunAt: new Date('2026-01-13T14:00:00Z'),
};

const handlers = {
  'periodicTask.get': () => task,
  'project.getById': () => ({ id: 'owner', slug: 'demo', name: 'Demo' }),
  'periodicTask.listExecutions': () => [],
};

function PeriodicTaskPanelStory() {
  return (
    <div className="h-[480px] w-[400px] border">
      <PeriodicTaskPanel periodicTaskId="agent-1" projectId="owner" />
    </div>
  );
}

const meta = {
  title: 'Workspace/PeriodicTaskPanel',
  component: PeriodicTaskPanelStory,
  parameters: { trpc: { handlers } },
} satisfies Meta<typeof PeriodicTaskPanelStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The Runs tab of a scheduled-automation workspace: its schedule, prompt and runs. */
export const Scheduled: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Review changes' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Manage automation' })).toHaveAttribute(
      'href',
      '/projects/demo/agents/agent-1'
    );
  },
};

export const ScheduledDark: Story = { ...Scheduled, globals: { theme: 'dark' } };

export const Paused: Story = {
  parameters: {
    trpc: { handlers: { ...handlers, 'periodicTask.get': () => ({ ...task, isEnabled: false }) } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Paused')).toBeVisible();
  },
};
