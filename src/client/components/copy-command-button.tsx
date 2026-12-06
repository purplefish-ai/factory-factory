import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

/** Copies a shell command with feedback, for a fix that is one line to paste. */
export function CopyCommandButton({ command }: { command: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => {
        navigator.clipboard.writeText(command).then(
          () => toast.success('Command copied'),
          () => toast.error("Couldn't copy the command")
        );
      }}
    >
      <CopyIcon className="size-3.5" aria-hidden="true" />
      Copy command
    </Button>
  );
}
