import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { ProviderHistoryPreviewBody } from './provider-history-preview';

const meta = {
  title: 'Workspace/ProviderHistoryPreview',
  component: ProviderHistoryPreviewBody,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof ProviderHistoryPreviewBody>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Transcript: Story = {
  args: {
    query: {
      data: {
        outcome: 'ready',
        truncated: true,
        updates: [
          {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: 'Where does this feature start?' },
          },
          {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Start in the **workspace** feature.' },
          },
        ],
      },
      error: null,
      isFetching: false,
      refetch: () => undefined,
    },
  },
  play: async ({ canvasElement }) => {
    const transcript = within(
      within(canvasElement).getByRole('region', { name: 'Conversation messages' })
    );
    await expect(transcript.getByText('Where does this feature start?')).toBeVisible();
    await expect(transcript.getByText('workspace')).toBeVisible();
  },
};

export const Unsupported: Story = {
  args: {
    query: {
      data: { outcome: 'unsupported' },
      error: null,
      isFetching: false,
      refetch: () => undefined,
    },
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/can still open the conversation/)).toBeVisible();
  },
};
