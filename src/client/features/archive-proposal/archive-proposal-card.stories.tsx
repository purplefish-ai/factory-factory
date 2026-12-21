import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, within } from 'storybook/test';
import { ArchiveProposalEditor } from './archive-proposal-card';
import { archiveProposalFixture } from './archive-proposal.fixture';

const meta = {
  title: 'Chat/Prompts/ArchiveProposalCard',
  component: ArchiveProposalEditor,
  parameters: { layout: 'padded' },
  args: {
    proposal: archiveProposalFixture,
    onConfirm: (ids: string[]) =>
      Promise.resolve({
        results: ids.map((workspaceId) => ({ workspaceId, outcome: 'archived' as const })),
      }),
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ArchiveProposalEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Proposed: Story = {};

export const UntickAndArchive: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Archive Tidy build scripts' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Archive 1 workspace' }));
    await expect(await canvas.findByText('Archived')).toBeInTheDocument();
  },
};
