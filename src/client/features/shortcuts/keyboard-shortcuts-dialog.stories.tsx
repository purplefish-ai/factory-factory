import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { KeyboardShortcutsDialog } from './keyboard-shortcuts-dialog';
const meta = {
  title: 'Navigation/KeyboardShortcutsDialog',
  component: KeyboardShortcutsDialog,
  args: {
    open: true,
    onOpenChange: () => undefined,
    environment: { platform: 'mac' },
  },
} satisfies Meta<typeof KeyboardShortcutsDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const MacBrowser: Story = {
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole('dialog', {
      name: 'Keyboard shortcuts',
    });
    await expect(within(dialog).getByText('Toggle planning mode')).toBeVisible();
    await expect(within(dialog).getByText('Option+Shift+P')).toBeInTheDocument();
    await expect(within(dialog).getByText('Previous item in Needs attention')).toBeVisible();
    await expect(within(dialog).getByText('Option+Shift+Up Arrow')).toBeInTheDocument();
    await expect(within(dialog).getByText('Option+Shift+Down Arrow')).toBeInTheDocument();
    await expect(within(dialog).getByText('Shift+Down Arrow')).toBeInTheDocument();
  },
};
export const WindowsBrowser: Story = {
  args: { environment: { platform: 'other' } },
};
export const Phone: Story = { globals: { viewport: { value: 'phone', isRotated: false } } };
