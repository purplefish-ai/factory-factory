import type { Meta, StoryObj } from '@storybook/react';
import { TRPCError } from '@trpc/server';
import { expect, within } from 'storybook/test';
import { CombinedChangesPanel } from './combined-changes-panel';
import { WorkspacePanelProvider } from './workspace-panel-context';

// Over 200 entries switches the panel to its virtualized tree, whose notices sit
// in a bar above the list instead of scrolling with it.
const manyFiles = Array.from({ length: 240 }, (_, index) => ({
  path: `src/generated/module-${String(index).padStart(3, '0')}.ts`,
  status: 'M' as const,
  staged: index % 5 === 0,
}));

const handlers = {
  'workspace.getGitStatus': () => ({ files: manyFiles }),
  'workspace.getDiffVsMain': () => ({ added: [], modified: [], deleted: [], noMergeBase: false }),
  'workspace.getUnpushedFiles': () => ({ files: [], hasUpstream: true }),
};

const meta = {
  title: 'Workspace/CombinedChangesPanel',
  component: CombinedChangesPanel,
  parameters: { layout: 'padded', trpc: { handlers } },
  decorators: [
    (Story) => (
      <WorkspacePanelProvider workspaceId="combined-changes-story">
        <div className="h-96 w-[360px] border bg-background text-foreground">
          <Story />
        </div>
      </WorkspacePanelProvider>
    ),
  ],
  args: { workspaceId: 'combined-changes-story' },
} satisfies Meta<typeof CombinedChangesPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A large change set with staged files shows the indicator legend above the tree. */
export const LargeChangeSet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Staged or not pushed to remote')).toBeVisible();
  },
};

/** A large change set with a failed source also shows the partial-data warning. */
export const LargeChangeSetPartialData: Story = {
  parameters: {
    trpc: {
      handlers: {
        ...handlers,
        'workspace.getUnpushedFiles': () => {
          throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'git failed' });
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText('Not-pushed detection unavailable; showing staged markers only.')
    ).toBeVisible();
  },
};
