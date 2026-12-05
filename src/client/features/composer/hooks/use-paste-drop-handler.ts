import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent } from 'react';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { collectAttachments } from '@/client/lib/attachment-file-conversion';
import {
  clipboardEventHasConfirmedImageType,
  clipboardEventHasImageItem,
  getClipboardImages,
  getClipboardText,
  isLargeText,
  textToAttachment,
} from '@/client/lib/paste-utils';
import type { MessageAttachment } from '@/lib/chat-protocol';
import { SUPPORTED_TEXT_EXTENSIONS } from '@/lib/image-utils';
import { useClipboardImageAttachment } from './use-clipboard-image-attachment';

interface UsePasteDropHandlerOptions {
  setAttachments: (
    updater: MessageAttachment[] | ((prev: MessageAttachment[]) => MessageAttachment[])
  ) => void;
  disabled?: boolean;
  clipboardImageEnabled?: boolean;
}

interface UsePasteDropHandlerReturn {
  handlePaste: (event: ReactClipboardEvent<HTMLTextAreaElement>) => void;
  handleDrop: (event: ReactDragEvent<HTMLTextAreaElement>) => void;
  handleDragOver: (event: ReactDragEvent<HTMLTextAreaElement>) => void;
  handleDragLeave: (event: ReactDragEvent<HTMLTextAreaElement>) => void;
  isDragging: boolean;
  clipboardImage: ReturnType<typeof useClipboardImageAttachment>;
}

function shouldConvertTextToAttachment(text: string | null): text is string {
  return !!text && text.trim().length > 0 && isLargeText(text);
}

async function handleClipboardImagePaste(
  event: ReactClipboardEvent<HTMLTextAreaElement>,
  setAttachments: (
    updater: MessageAttachment[] | ((prev: MessageAttachment[]) => MessageAttachment[])
  ) => void,
  hasConfirmedImageType: boolean
): Promise<void> {
  try {
    const { attachments: imageAttachments, errors } = await getClipboardImages(event.nativeEvent);
    if (imageAttachments.length > 0) {
      setAttachments((prev) => [...prev, ...imageAttachments]);
    }
    if (errors.length > 0) {
      toast.error(errors.join('; '));
      return;
    }
    if (imageAttachments.length === 0 && hasConfirmedImageType) {
      toast.error(
        "Couldn't read the image from your clipboard. Try copying it again, or drag the file in instead."
      );
    }
    // An empty-type-only paste (no confirmed image/* item) that produced
    // nothing usable wasn't necessarily an image paste attempt — fail
    // silently rather than showing a misleading image-specific error.
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't paste image";
    toast.error(message);
  }
}

async function handleFileDrop(
  files: FileList,
  setAttachments: (
    updater: MessageAttachment[] | ((prev: MessageAttachment[]) => MessageAttachment[])
  ) => void
): Promise<void> {
  const { attachments: newAttachments, errors } = await collectAttachments({
    mode: 'images-and-text',
    files,
  });

  if (newAttachments.length > 0) {
    setAttachments((prev) => [...prev, ...newAttachments]);
  }

  if (errors.length > 0) {
    const supportedExts = SUPPORTED_TEXT_EXTENSIONS.join(', ');
    const formattedErrors = errors.map(({ fileName, message }) => `${fileName}: ${message}`);
    toast.error(
      `Couldn't add ${errors.length} ${errors.length === 1 ? 'file' : 'files'}. ${formattedErrors.join(
        '; '
      )}\n\nSupported text files: ${supportedExts}`
    );
  }
}

/**
 * Hook to handle paste and drag-drop events for the chat input.
 *
 * Paste behavior:
 * - Images: Always convert to attachments
 * - Large text (20+ lines or 2000+ chars): Convert to text attachment
 * - Small text: Default behavior (insert inline)
 *
 * Drop behavior:
 * - Image files: Convert to attachments
 * - Text files (.txt, .md, etc.): Convert to text attachments
 * - Other files: Show error toast
 */
export function usePasteDropHandler({
  setAttachments,
  disabled = false,
  clipboardImageEnabled = false,
}: UsePasteDropHandlerOptions): UsePasteDropHandlerReturn {
  const [isDragging, setIsDragging] = useState(false);
  const clipboardImage = useClipboardImageAttachment(
    clipboardImageEnabled,
    disabled,
    setAttachments
  );
  const { onNativeImagePaste } = clipboardImage;

  /**
   * Handle paste events.
   * - Check for images first (they take priority)
   * - Check for large text (convert to attachment)
   * - Small text falls through to default behavior
   */
  const handlePaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      if (disabled) {
        return;
      }

      // Check for images first
      if (clipboardEventHasImageItem(event.nativeEvent)) {
        event.preventDefault();
        const hasConfirmedImageType = clipboardEventHasConfirmedImageType(event.nativeEvent);
        // An untyped native item can still resolve to the system clipboard PNG.
        onNativeImagePaste();
        void handleClipboardImagePaste(event, setAttachments, hasConfirmedImageType);
        return;
      }

      // Check for large text (must have non-whitespace content)
      const text = getClipboardText(event.nativeEvent);
      if (shouldConvertTextToAttachment(text)) {
        event.preventDefault();
        const attachment = textToAttachment(text);
        setAttachments((prev) => [...prev, attachment]);
        return;
      }

      // Small text - let default behavior handle it (inserts inline)
    },
    [disabled, onNativeImagePaste, setAttachments]
  );

  /**
   * Handle drop events.
   * - Accept image files and convert to attachments
   * - Accept text files and convert to text attachments
   * - Show error for unsupported file types
   */
  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLTextAreaElement>) => {
      event.preventDefault();
      setIsDragging(false);

      if (disabled) {
        return;
      }

      const files = event.dataTransfer?.files;
      if (!files || files.length === 0) {
        return;
      }

      void handleFileDrop(files, setAttachments);
    },
    [disabled, setAttachments]
  );

  /**
   * Handle drag over to show visual feedback.
   */
  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLTextAreaElement>) => {
      event.preventDefault();
      if (!disabled) {
        setIsDragging(true);
      }
    },
    [disabled]
  );

  /**
   * Handle drag leave to hide visual feedback.
   */
  const handleDragLeave = useCallback((event: ReactDragEvent<HTMLTextAreaElement>) => {
    event.preventDefault();
    setIsDragging(false);
  }, []);

  return {
    handlePaste,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    isDragging,
    clipboardImage,
  };
}
