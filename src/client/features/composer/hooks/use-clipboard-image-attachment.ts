import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { readClipboardImageAttachment } from '@/client/lib/paste-utils';
import type { MessageAttachment } from '@/lib/chat-protocol';

const unavailableMessage =
  "Couldn't read an image from the clipboard. Try copying it again or use the file picker.";

function hasClipboardImage(event: Event): boolean {
  // Chrome reports available types separately from the actual clipboard data.
  return 'types' in event && Array.isArray(event.types) && event.types.includes('image/png');
}

export function useClipboardImageAttachment(
  enabled: boolean,
  disabled: boolean,
  setAttachments: React.Dispatch<React.SetStateAction<MessageAttachment[]>>
) {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  const available = enabled && typeof clipboard?.read === 'function';
  const [offer, setOffer] = useState<number | null>(null);
  const nextOffer = useRef(0);
  const lastChangeId = useRef<bigint | undefined>(undefined);
  const activeRead = useRef<symbol | null>(null);

  useEffect(() => {
    if (typeof clipboard?.read !== 'function') {
      return;
    }

    const onClipboardChange = (event: Event) => {
      const changeId = 'changeId' in event ? event.changeId : undefined;
      if (typeof changeId === 'bigint' && changeId === lastChangeId.current) {
        return;
      }
      if (typeof changeId === 'bigint') {
        lastChangeId.current = changeId;
      }
      setOffer(hasClipboardImage(event) ? ++nextOffer.current : null);
    };

    clipboard.addEventListener('clipboardchange', onClipboardChange);
    return () => clipboard.removeEventListener('clipboardchange', onClipboardChange);
  }, [clipboard]);

  // A read may still be waiting for the browser's prompt when the draft closes.
  useLayoutEffect(() => {
    if (!available || disabled) {
      return undefined;
    }

    return () => {
      activeRead.current = null;
    };
  }, [available, disabled]);

  const dismiss = useCallback(() => setOffer(null), []);
  const cancelPendingPaste = useCallback(() => {
    activeRead.current = null;
  }, []);

  const onNativeImagePaste = useCallback(() => {
    cancelPendingPaste();
    dismiss();
  }, [cancelPendingPaste, dismiss]);

  const paste = useCallback(
    async (preview?: Blob) => {
      if (!available || disabled || activeRead.current) {
        return;
      }

      const read = Symbol();
      activeRead.current = read;
      dismiss();
      const result = await readClipboardImageAttachment(preview).catch(() => null);
      if (activeRead.current !== read) {
        return;
      }
      activeRead.current = null;
      if (!result?.attachments.length) {
        toast.error(result?.errors.join('; ') || unavailableMessage);
        return;
      }
      setAttachments((prev) => [...prev, ...result.attachments]);
    },
    [available, disabled, dismiss, setAttachments]
  );

  return {
    suggested: available && !disabled && offer !== null,
    offer,
    paste: available ? paste : undefined,
    dismiss,
    onNativeImagePaste,
    cancelPendingPaste,
  };
}
