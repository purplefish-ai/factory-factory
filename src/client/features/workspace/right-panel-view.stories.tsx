import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { FollowLog } from './follow-log';
import { RightPanelView } from './right-panel-view';
import { rightPanelModelFixture } from './right-panel-view.story-fixtures';

const devLog = [
  'Connected!',
  '',
  '> vite --port 5173',
  '',
  '  VITE v7.1.3  ready in 412 ms',
  '',
  '  ➜  Local:   http://localhost:5173/',
  '[vite] hmr update /src/client/routes/root.tsx',
  '',
].join('\n');

const meta = {
  title: 'Workspace/RightPanelView',
  component: RightPanelView,
  parameters: { layout: 'fullscreen' },
  args: {
    workspaceId: 'right-panel-view-story',
    model: rightPanelModelFixture(),
    topPanel: <div className="p-4 text-sm text-muted-foreground">Workspace tools</div>,
    setupLogsPanel: (
      <FollowLog output="$ pnpm install\nDone in 8.2s\n" emptyMessage="" className="h-full" />
    ),
  },
  render: (args) => (
    <div className="h-[560px] w-[720px] border">
      <RightPanelView {...args} />
    </div>
  ),
} satisfies Meta<typeof RightPanelView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SetupLog: Story = {};

export const DevServerLog: Story = {
  args: {
    model: rightPanelModelFixture({
      activeBottomTab: 'dev-logs',
      lastLogsTab: 'dev-logs',
      devLogsOutput: devLog,
    }),
  },
};

export const DevServerLogDark: Story = { ...DevServerLog, globals: { theme: 'dark' } };

/** A failed setup turns the Logs tab red; a dropped post-run stream shows on its source. */
export const FailedSetupAndDroppedStream: Story = {
  args: {
    model: rightPanelModelFixture({
      activeBottomTab: 'post-run-logs',
      lastLogsTab: 'post-run-logs',
      logStatuses: { 'setup-logs': 'danger', 'dev-logs': 'working', 'post-run-logs': 'danger' },
      logsGroupStatus: 'danger',
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Waiting for post-run script output…')).toBeVisible();
    const sources = canvas.getByRole('tablist', { name: 'Log source' });
    const postRun = within(sources).getByRole('tab', { name: 'Post-Run' });
    await expect(postRun).toHaveAttribute('aria-selected', 'true');
    await expect(postRun.querySelector('[data-status-tone]')).toHaveAttribute(
      'data-status-tone',
      'danger'
    );
  },
};

export const SelectsLogSource: Story = {
  args: { model: rightPanelModelFixture({ onBottomTabChange: fn(), onOpenLogs: fn() }) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Dev' }));
    await expect(args.model.onBottomTabChange).toHaveBeenCalledWith('dev-logs');
    await userEvent.click(canvas.getByRole('tab', { name: 'Logs' }));
    await expect(args.model.onOpenLogs).toHaveBeenCalled();
  },
};
