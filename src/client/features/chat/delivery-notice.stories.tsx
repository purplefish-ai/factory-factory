import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { DeliveryNotice } from './delivery-notice';
import type { PromptReview } from './pending-submissions';

const meta = {
  title: 'Chat/Transcript/DeliveryNotice',
  component: DeliveryNotice,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof DeliveryNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

const review: PromptReview = {
  attempts: [],
  missing: [],
  busy: false,
  hold: null,
  decide: fn(),
  replace: fn(),
  discard: fn(),
};
const failure = {
  messageId: 'queued-1',
  code: 'startup',
  count: 2,
  firstAt: '2026-12-17T12:00:00Z',
  lastAt: '2026-12-17T12:00:01Z',
} as const;

export const Retrying: Story = {
  args: { review: { ...review, failure: { ...failure, state: 'retrying' } } },
};

export const Paused: Story = {
  args: {
    review: {
      ...review,
      hold: 'startup',
      resume: fn(),
      failure: { ...failure, count: 3, lastAt: '2026-12-17T12:00:03Z', state: 'paused' },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText('3 failures'));
    await expect(await canvas.findByText('The agent couldn’t start.')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
  },
};

export const Recovered: Story = {
  args: { review: { ...review, failure: { ...failure, state: 'recovered' } } },
};

export const MissingConversation: Story = {
  args: {
    review: {
      ...review,
      hold: 'missing',
      resume: fn(),
      startNew: fn(),
      failure: { ...failure, code: 'missing', state: 'paused' },
    },
  },
};

export const ConfirmReplacement: Story = {
  ...MissingConversation,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Start new conversation' }));
    const dialog = await within(document.body).findByRole('alertdialog');
    await expect(dialog).toHaveTextContent('without the previous conversation’s context');
  },
};
