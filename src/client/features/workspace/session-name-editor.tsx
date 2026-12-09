import { useId, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FieldError } from '@/client/components/field-error';
import { trpc } from '@/client/data/trpc';
import { useMounted } from '@/client/hooks/use-mounted';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/** Edits a chat name beside the tabs, preserving their selection semantics. */
export function SessionNameEditor({
  sessionId,
  workspaceId,
  name,
  onDone,
}: {
  sessionId: string;
  workspaceId: string;
  name: string;
  onDone: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // A save that settles after the editor closes must not close a newer editor.
  const mounted = useMounted();
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const [value, setValue] = useState(name);
  const [error, setError] = useState(false);
  const errorId = useId();
  // Enter and the blur it can cause both call save before React re-renders
  // with the mutation pending, so a ref blocks the second call.
  const inFlight = useRef(false);
  const cancelled = useRef(false);
  const utils = trpc.useUtils();
  const update = trpc.session.updateSession.useMutation({
    meta: { errorToast: false },
    // Stay pending until the tabs show the new name.
    onSuccess: () => utils.session.listSessions.invalidate({ workspaceId }),
  });
  const saving = update.isPending;
  const save = async () => {
    if (inFlight.current || cancelled.current) {
      return;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed === name) {
      onDone();
      return;
    }
    inFlight.current = true;
    setError(false);
    try {
      const saved = await update.mutateAsync({ id: sessionId, name: trimmed });
      if ('providerTitleSync' in saved && saved.providerTitleSync === 'failed') {
        toast.warning("Chat renamed here. Couldn't sync the provider title.");
      }
      if (mounted.current) {
        onDone();
      }
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
    }
  };
  return (
    <Popover open={error}>
      <PopoverAnchor asChild>
        <div className="relative shrink-0 px-1">
          <Input
            aria-label="Chat name"
            value={value}
            readOnly={saving}
            aria-busy={saving}
            aria-invalid={error}
            aria-describedby={error ? errorId : undefined}
            ref={inputRef}
            onChange={(event) => setValue(event.target.value)}
            onBlur={() => {
              if (!error) {
                void save();
              }
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void save();
              } else if (event.key === 'Escape' && !event.nativeEvent.isComposing && !saving) {
                event.preventDefault();
                cancelled.current = true;
                onDone();
              }
            }}
            className={cn('h-6 w-40 text-sm', saving && 'pr-7')}
          />
          {saving && (
            <Spinner
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground"
            />
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        aria-label="Chat rename error"
        side="bottom"
        align="end"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className="p-2"
      >
        <FieldError id={errorId} size="sm">
          Couldn't rename chat. Press Enter to retry or Escape to cancel.
        </FieldError>
      </PopoverContent>
    </Popover>
  );
}
