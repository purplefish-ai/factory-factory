import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { CopyButton } from './copy-button';

const writeText = fn((_text: string) => Promise.resolve());

const meta = {
  title: 'Shared/CopyButton',
  component: CopyButton,
  parameters: { layout: 'centered' },
  args: {
    text: 'ff-verify-7d3k2',
    label: 'Copy message',
    announcement: 'Test message copied to the clipboard',
    variant: 'outline',
  },
  // A stub keeps the story independent of the browser's clipboard permission.
  beforeEach: () => {
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    return () => {
      Reflect.deleteProperty(navigator, 'clipboard');
    };
  },
} satisfies Meta<typeof CopyButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Shows Copied with a check for two seconds and announces the copy. */
export const Labelled: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy message' }));
    await expect(writeText).toHaveBeenCalledWith('ff-verify-7d3k2');
    await expect(canvas.getByRole('button', { name: 'Copied' })).toBeVisible();
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'Test message copied to the clipboard'
    );
  },
};

/** An icon-only IconButton whose label is its name and tooltip. */
export const IconOnly: Story = {
  args: {
    display: 'icon',
    label: 'Copy error',
    copiedLabel: 'Error copied',
    variant: 'ghost',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy error' }));
    await expect(canvas.getByRole('button', { name: 'Error copied' })).toBeVisible();
  },
};
