import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { ProviderHistoryList } from './provider-history-action';

const meta = {
  title: 'Workspace/ProviderHistory',
  component: ProviderHistoryList,
  args: {
    rows: [
      {
        sessionId: 'provider-1',
        title: 'Trace session startup time',
        updatedAt: '2026-12-08T18:36:00.000Z',
      },
      { sessionId: 'provider-2', title: null, updatedAt: null },
    ],
    onOpen: fn(),
    onPreview: fn(),
    onLoadMore: fn(),
    onRetry: fn(),
  },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof ProviderHistoryList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Results: Story = {
  args: { hasNextPage: true },
  play: async ({ canvasElement, args }) => {
    const view = within(canvasElement);
    await userEvent.click(view.getByRole('button', { name: 'Load more' }));
    await expect(args.onLoadMore).toHaveBeenCalledOnce();
    await userEvent.click(view.getByRole('button', { name: 'Preview Trace session startup time' }));
    await expect(args.onPreview).toHaveBeenCalledWith(args.rows[0]);
    await expect(args.onOpen).not.toHaveBeenCalled();
    await userEvent.click(view.getByRole('button', { name: /^Trace session startup time/ }));
    await expect(args.onOpen).toHaveBeenCalledWith(args.rows[0]);
  },
};

export const OpenConflict: Story = {
  args: { openError: 'Close the conversation in its other client, then try again.' },
  play: async ({ canvasElement, args }) => {
    await expect(within(canvasElement).getByRole('alert')).toHaveTextContent(args.openError ?? '');
  },
};
