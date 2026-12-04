import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldError } from './field-error';

const meta = {
  title: 'Shared/FieldError',
  component: FieldError,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  args: { children: "Couldn't save the automation. The schedule is invalid." },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FieldError>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A failed request under a form, above its actions. */
export const FormError: Story = {
  render: (args) => (
    <form className="space-y-3" onSubmit={(event) => event.preventDefault()}>
      <div className="space-y-1">
        <Label htmlFor="story-name">Name</Label>
        <Input id="story-name" defaultValue="Nightly triage" />
      </div>
      <FieldError {...args} />
      <Button type="submit">Save</Button>
    </form>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('alert')).toHaveTextContent(
      "Couldn't save the automation."
    );
  },
};

/** A rejected value on a dense surface, tied to its input with `aria-describedby`. */
export const DenseFieldError: Story = {
  args: { size: 'sm', id: 'story-font-error', children: 'Enter a CSS font-family list.' },
  render: (args) => (
    <div className="space-y-1">
      <Input
        aria-label="Code font family"
        aria-invalid
        aria-describedby="story-font-error"
        defaultValue="Fira Code;"
        className="font-mono text-sm"
      />
      <FieldError {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('textbox', { name: 'Code font family' })
    ).toHaveAccessibleDescription('Enter a CSS font-family list.');
  },
};

/** A long server message wraps instead of overflowing. */
export const LongMessage: Story = {
  args: {
    children:
      'Request failed: https://api.github.com/repos/purplefish-ai/factory-factory/pulls/123456789/requested_reviewers returned 422 Unprocessable Entity',
  },
};
