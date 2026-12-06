import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { useCopyToClipboard } from '@/client/hooks/use-copy-to-clipboard';
import { Button } from '@/components/ui/button';

/** Copies a shell command with feedback, for a fix that is one line to paste. */
export function CopyCommandButton({ command }: { command: string }) {
  const { copy, copied } = useCopyToClipboard();
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => {
        void copy(command);
      }}
    >
      {copied ? (
        <CheckIcon className="size-3.5" aria-hidden="true" />
      ) : (
        <CopyIcon className="size-3.5" aria-hidden="true" />
      )}
      {copied ? 'Copied' : 'Copy command'}
      {/* The label swap is silent; this is what a screen reader hears. */}
      <span role="status" className="sr-only">
        {copied ? 'Command copied' : ''}
      </span>
    </Button>
  );
}
