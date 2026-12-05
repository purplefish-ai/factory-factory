import { ClipboardIcon } from '@phosphor-icons/react/dist/csr/Clipboard';
import { ImageIcon } from '@phosphor-icons/react/dist/csr/Image';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { IconButton } from '@/client/components/icon-button';
import { getClipboardImageBlob } from '@/client/lib/clipboard-image';
import { Button } from '@/components/ui/button';

interface ClipboardThumbnail {
  image: Blob;
  url: string;
}

async function readThumbnail(isVisible: () => boolean): Promise<Blob | null> {
  // The browser reports image metadata separately. Fetch the pixels only when
  // clipboard-read access has already been granted.
  const permission = await navigator.permissions?.query({
    name: 'clipboard-read' as PermissionName,
  });
  return permission?.state === 'granted' && isVisible() ? getClipboardImageBlob() : null;
}

function useClipboardThumbnail(buttonRef: RefObject<HTMLButtonElement | null>, enabled: boolean) {
  const [preview, setPreview] = useState<ClipboardThumbnail | null>(null);

  useEffect(() => {
    const button = buttonRef.current;
    if (!(enabled && button) || typeof IntersectionObserver === 'undefined') {
      return;
    }
    let disposed = false;
    let url: string | undefined;
    const isVisible = () => !disposed && document.hasFocus() && button.getClientRects().length > 0;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) {
        return;
      }
      observer.disconnect();
      void readThumbnail(isVisible)
        .then((image) => {
          if (!(image && isVisible())) {
            return;
          }
          url = URL.createObjectURL(image);
          setPreview({ image, url });
        })
        .catch(() => undefined);
    });

    observer.observe(button);
    return () => {
      disposed = true;
      observer.disconnect();
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [buttonRef, enabled]);

  return preview;
}

export function ClipboardImageSuggestion({
  inputRef,
  clipboardImage,
  obscured,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  clipboardImage: {
    suggested: boolean;
    offer?: number | null;
    paste?: (preview?: Blob) => Promise<void>;
    dismiss: () => void;
  };
  obscured?: boolean;
}) {
  const { suggested, offer, paste, dismiss } = clipboardImage;
  if (!(suggested && paste) || obscured) {
    return null;
  }
  return (
    <ClipboardImagePill
      key={offer}
      inputRef={inputRef}
      paste={paste}
      dismiss={dismiss}
      previewEnabled={offer != null}
    />
  );
}

function ClipboardImagePill({
  inputRef,
  paste,
  dismiss,
  previewEnabled,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  paste: (preview?: Blob) => Promise<void>;
  dismiss: () => void;
  previewEnabled: boolean;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const preview = useClipboardThumbnail(buttonRef, previewEnabled);
  return (
    <div className="absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 items-center px-0.5 text-popover-foreground before:pointer-events-none before:absolute before:inset-x-0 before:top-1/2 before:h-7 before:-translate-y-1/2 before:rounded-full before:border before:border-border before:bg-popover before:shadow-md group-focus-within/clipboard:flex">
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="compact"
        className="relative rounded-full"
        aria-label="Paste image as attachment"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          void paste(preview?.image);
          inputRef.current?.focus({ preventScroll: true });
        }}
      >
        {preview ? (
          <img src={preview.url} alt="" className="size-5 rounded-sm bg-muted object-contain" />
        ) : (
          <ImageIcon />
        )}
        Paste
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-compact"
        className="relative rounded-full text-muted-foreground"
        aria-label="Dismiss clipboard image"
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          dismiss();
          inputRef.current?.focus({ preventScroll: true });
        }}
      >
        <XIcon />
      </Button>
    </div>
  );
}

export function PasteImageButton({
  onPaste,
  disabled,
}: {
  onPaste: () => Promise<void>;
  disabled: boolean;
}) {
  return (
    <IconButton
      type="button"
      label="Paste image"
      size="icon-compact"
      disabled={disabled}
      tooltipSide="top"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        void onPaste();
      }}
    >
      <ClipboardIcon />
    </IconButton>
  );
}
