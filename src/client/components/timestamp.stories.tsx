import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { formatDateTime } from '@/client/lib/date-time';
import { Timestamp } from './timestamp';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const fixed = '2026-11-04T10:23:45.678Z';

const meta = {
  title: 'Shared/Timestamp',
  component: Timestamp,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  args: { value: minutesAgo(5), format: 'relative' },
} satisfies Meta<typeof Timestamp>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Recency in a list row; hover for the exact moment. */
export const Relative: Story = {
  args: { className: 'text-xs text-muted-foreground' },
  play: async ({ canvasElement, args }) => {
    const time = canvasElement.querySelector('time');
    await expect(time).toHaveTextContent('5 minutes ago');
    await expect(time).toHaveAttribute(
      'title',
      formatDateTime(args.value, { precision: 'second' })
    );
  },
};

/** Each format for the same moment, as metadata rows show them. */
export const Formats: Story = {
  render: () => (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">relative</dt>
      <dd>
        <Timestamp value={minutesAgo(0)} format="relative" />,{' '}
        <Timestamp value={minutesAgo(90)} format="relative" />,{' '}
        <Timestamp value={minutesAgo(3 * 24 * 60)} format="relative" />,{' '}
        <Timestamp value={minutesAgo(-120)} format="relative" />
      </dd>
      <dt className="text-muted-foreground">date</dt>
      <dd>
        <Timestamp value={fixed} format="date" />
      </dd>
      <dt className="text-muted-foreground">datetime</dt>
      <dd>
        <Timestamp value={fixed} format="datetime" />
      </dd>
      <dt className="text-muted-foreground">datetime, seconds</dt>
      <dd>
        <Timestamp value={fixed} format="datetime" precision="second" />
      </dd>
      <dt className="text-muted-foreground">time</dt>
      <dd>
        <Timestamp value={fixed} format="time" />
      </dd>
      <dt className="text-muted-foreground">invalid</dt>
      <dd>
        <Timestamp value="not a date" format="datetime" />
      </dd>
    </dl>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('now')).toBeVisible();
    await expect(canvas.getByText('2 hours ago')).toBeVisible();
    await expect(canvas.getByText('3 days ago')).toBeVisible();
    await expect(canvas.getByText('in 2 hours')).toBeVisible();
    await expect(canvas.getByText('Unknown date')).not.toHaveAttribute('datetime');
  },
};
