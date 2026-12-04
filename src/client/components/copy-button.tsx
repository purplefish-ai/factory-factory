import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import type { ComponentProps } from 'react';
import { IconButton } from '@/client/components/icon-button';
import { useCopyToClipboard } from '@/client/hooks/use-copy-to-clipboard';
import { Button } from '@/components/ui/button';

type CopyButtonProps = Pick<ComponentProps<typeof Button>, 'variant' | 'className'> & {
  /** The text written to the clipboard. */
  text: string;
  /** The action, such as "Copy error": the visible text, or the icon button's name and tooltip. */
  label: string;
  /** Replaces `label` for a moment after a copy succeeds. */
  copiedLabel?: string;
  /** Read by screen readers after a copy succeeds. */
  announcement?: string;
  /** `labelled` shows the label beside the icon; `icon` is an IconButton. */
  display?: 'labelled' | 'icon';
};

/**
 * Copies `text`, swaps the copy icon for a check while `copied`, and announces
 * the copy in a polite live region. Clipboard failures show an error toast
 * (`useCopyToClipboard`).
 */
export function CopyButton({
  text,
  label,
  copiedLabel = 'Copied',
  announcement = 'Copied to the clipboard',
  display = 'labelled',
  variant,
  className,
}: CopyButtonProps) {
  const { copied, copies, copy } = useCopyToClipboard();
  const StateIcon = copied ? CheckIcon : CopyIcon;
  const currentLabel = copied ? copiedLabel : label;
  const onClick = () => void copy(text);
  return (
    <>
      {display === 'icon' ? (
        <IconButton
          type="button"
          label={currentLabel}
          size="icon-sm"
          variant={variant}
          className={className}
          onClick={onClick}
        >
          <StateIcon aria-hidden="true" />
        </IconButton>
      ) : (
        <Button type="button" size="sm" variant={variant} className={className} onClick={onClick}>
          <StateIcon aria-hidden="true" />
          {currentLabel}
        </Button>
      )}
      <span role="status" className="sr-only">
        {/* A repeat copy alternates a trailing space, so the live region changes and is read again. */}
        {copied ? `${announcement}${copies % 2 === 1 ? '' : '\u00a0'}` : ''}
      </span>
    </>
  );
}
