import type { Meta, StoryObj } from '@storybook/react';
import { useRef, useState } from 'react';
import { expect, fn } from 'storybook/test';
import { Textarea } from '@/components/ui/textarea';
import { ClipboardImageSuggestion, PasteImageButton } from './clipboard-image-actions';

function ClipboardImageComposer({
  suggested,
  onPaste,
}: {
  suggested: boolean;
  onPaste: () => Promise<void>;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [dismissed, setDismissed] = useState(false);

  return (
    <div className="group/clipboard relative mt-14 w-80 max-w-full">
      <Textarea ref={inputRef} aria-label="Message" defaultValue="Here’s what I’m seeing." />
      <ClipboardImageSuggestion
        inputRef={inputRef}
        clipboardImage={{
          suggested: suggested && !dismissed,
          paste: onPaste,
          dismiss: () => setDismissed(true),
        }}
      />
      <PasteImageButton onPaste={onPaste} disabled={false} />
    </div>
  );
}

const meta = {
  title: 'Chat/Input/ClipboardImageActions',
  component: ClipboardImageComposer,
  args: { onPaste: fn(async () => undefined) },
} satisfies Meta<typeof ClipboardImageComposer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ImageSuggestion: Story = {
  args: { suggested: true },
  play: async ({ args, canvas, userEvent }) => {
    const input = canvas.getByRole('textbox', { name: 'Message' });
    await userEvent.click(input);
    const paste = canvas.getByRole('button', { name: 'Paste image as attachment' });
    await userEvent.click(paste);
    await expect(args.onPaste).toHaveBeenCalledOnce();
    await expect(input).toHaveValue('Here’s what I’m seeing.');

    await userEvent.click(canvas.getByRole('button', { name: 'Dismiss clipboard image' }));
    await expect(paste).not.toBeInTheDocument();
    await expect(input).toHaveFocus();
  },
};

export const PasteControl: Story = {
  args: { suggested: false },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Paste image' }));
    await expect(args.onPaste).toHaveBeenCalledOnce();
  },
};
