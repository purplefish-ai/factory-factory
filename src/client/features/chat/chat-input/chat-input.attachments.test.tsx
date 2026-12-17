// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { MessageAttachment } from '@/lib/chat-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { ChatInput } from './chat-input';

const clipboard = vi.hoisted(() => ({
  hasImage: false,
  text: null as string | null,
  readImage: vi.fn(),
  pendingImages: [] as Array<(attachments: MessageAttachment[]) => void>,
}));

vi.mock('@/client/lib/paste-utils', () => ({
  clipboardEventHasImageItem: () => clipboard.hasImage,
  clipboardEventHasConfirmedImageType: () => clipboard.hasImage,
  getClipboardText: () => clipboard.text,
  isLargeText: () => true,
  textToAttachment: (text: string): MessageAttachment => ({
    id: `text-${text}`,
    name: 'Pasted text',
    type: 'text/plain',
    size: text.length,
    data: text,
    contentType: 'text',
  }),
  readClipboardImageAttachment: clipboard.readImage,
  getClipboardImages: () =>
    new Promise<{ attachments: MessageAttachment[]; errors: string[] }>((resolve) => {
      clipboard.pendingImages.push((attachments) => resolve({ attachments, errors: [] }));
    }),
}));

function image(id: string): MessageAttachment {
  return { id, name: `${id}.png`, type: 'image/png', size: 3, data: 'abc', contentType: 'image' };
}

let latestAttachments: MessageAttachment[] = [];
let setHostAttachments: React.Dispatch<React.SetStateAction<MessageAttachment[]>> = () => {
  throw new Error('Host not rendered');
};

// Mirrors the workspace composer: attachments live in the parent's state.
function Host({ withClipboard }: { withClipboard: boolean }) {
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [draft, setDraft] = useState(withClipboard ? 'Send this draft' : undefined);
  latestAttachments = attachments;
  setHostAttachments = setAttachments;
  return (
    <ChatInput
      onSend={() => setDraft('')}
      value={draft}
      capabilities={{
        ...EMPTY_CHAT_BAR_CAPABILITIES,
        attachments: { enabled: withClipboard, kinds: ['image'] },
      }}
      attachments={attachments}
      onAttachmentsChange={setAttachments}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  clipboard.hasImage = false;
  clipboard.text = null;
  clipboard.pendingImages.length = 0;
  clipboard.readImage.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

async function renderHost(withClipboard = false) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = trpc.createClient({ links: [] });
  latestAttachments = [];

  await act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <trpc.Provider client={client} queryClient={queryClient}>
          <TooltipProvider>
            <Host withClipboard={withClipboard} />
          </TooltipProvider>
        </trpc.Provider>
      </QueryClientProvider>
    )
  );

  return {
    container,
    paste: async () => {
      const textarea = container.querySelector('textarea');
      if (!textarea) {
        throw new Error('Missing composer textarea');
      }
      await act(() => {
        textarea.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
      });
    },
    cleanup: async () => {
      await act(() => root.unmount());
      queryClient.clear();
      container.remove();
    },
  };
}

describe('ChatInput controlled attachments', () => {
  it('does not add a pending clipboard image to the next draft after send', async () => {
    const pending = Promise.withResolvers<{ attachments: MessageAttachment[]; errors: string[] }>();
    clipboard.readImage.mockReturnValue(pending.promise);
    const browserClipboard = Object.assign(new EventTarget(), { read: vi.fn() });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: browserClipboard });
    const host = await renderHost(true);
    try {
      await act(() => {
        browserClipboard.dispatchEvent(
          Object.assign(new Event('clipboardchange'), {
            types: ['image/png'],
            changeId: 1n,
          })
        );
      });
      const paste = host.container.querySelector<HTMLButtonElement>(
        '[aria-label="Paste image as attachment"]'
      );
      const send = host.container.querySelector<HTMLButtonElement>('[aria-label="Send message"]');
      expect(paste).not.toBeNull();
      expect(send).not.toBeNull();
      await act(() => paste?.click());
      expect(clipboard.readImage).toHaveBeenCalledTimes(1);

      await act(() => send?.click());
      expect(host.container.querySelector('textarea')?.value).toBe('');
      await act(() => pending.resolve({ attachments: [image('screenshot')], errors: [] }));
      expect(latestAttachments).toEqual([]);
    } finally {
      await host.cleanup();
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('keeps every pasted attachment when an image finishes converting after a later paste', async () => {
    const host = await renderHost();
    try {
      // A screenshot paste starts converting asynchronously...
      clipboard.hasImage = true;
      await host.paste();
      expect(clipboard.pendingImages).toHaveLength(1);

      // ...while the user pastes a large log, which attaches immediately.
      clipboard.hasImage = false;
      clipboard.text = 'stack trace';
      await host.paste();
      expect(latestAttachments.map((attachment) => attachment.id)).toEqual(['text-stack trace']);

      // The screenshot conversion finishes afterwards.
      await act(async () => {
        clipboard.pendingImages[0]?.([image('screenshot')]);
        await Promise.resolve();
      });

      expect(latestAttachments.map((attachment) => attachment.id)).toEqual([
        'text-stack trace',
        'screenshot',
      ]);
    } finally {
      await host.cleanup();
    }
  });

  it('keeps a parent attachment write that lands before the composer re-renders', async () => {
    const host = await renderHost();
    try {
      clipboard.hasImage = true;
      await host.paste();
      expect(clipboard.pendingImages).toHaveLength(1);

      // The workspace drop zone appends through the parent's setter, and the
      // paste conversion finishes before React renders that write.
      await act(async () => {
        setHostAttachments((previous) => [...previous, image('dropped')]);
        clipboard.pendingImages[0]?.([image('screenshot')]);
        await Promise.resolve();
      });

      expect(latestAttachments.map((attachment) => attachment.id)).toEqual([
        'dropped',
        'screenshot',
      ]);
    } finally {
      await host.cleanup();
    }
  });
});
