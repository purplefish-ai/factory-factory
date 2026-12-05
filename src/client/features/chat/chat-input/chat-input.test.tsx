// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createEmptyTokenStats } from '@/lib/chat-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES, type ChatBarCapabilities } from '@/shared/chat-capabilities';
import { ChatInput } from './chat-input';

const mocks = vi.hoisted(() => ({
  cancelPendingPaste: vi.fn(),
  fileSelect: vi.fn(async () => undefined),
  callbacks: [] as unknown[],
  quickActionOpeners: [] as unknown[],
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    codexAccounts: {
      list: { useQuery: () => ({ data: [{ id: 'work', label: 'Work' }] }) },
    },
    workspace: { listAllFiles: {} },
  },
}));

vi.mock('@/client/features/composer', () => ({
  ClipboardImageSuggestion: () => null,
  FileMentionPalette: () => null,
  SlashCommandPalette: () => null,
  useFileMentions: () => ({}),
  usePasteDropHandler: () => ({ clipboardImage: { cancelPendingPaste: mocks.cancelPendingPaste } }),
  useSlashCommands: () => ({}),
}));
vi.mock('./hooks/use-textarea-resize', () => ({ useTextareaResize: () => undefined }));
vi.mock('./hooks/use-chat-input-actions', () => ({
  useChatInputActions: ({ onOpenQuickActions }: { onOpenQuickActions?: () => void }) => {
    mocks.quickActionOpeners.push(onOpenQuickActions);
    return { handleFileSelect: mocks.fileSelect };
  },
}));
vi.mock('./components/input-controls', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./components/input-controls')>()),
  AttachmentSection: () => null,
  LeftControls: ({ onFileSelect }: { onFileSelect: unknown }) => {
    mocks.callbacks.push(onFileSelect);
    return null;
  },
}));

vi.mock('@/client/features/chat/usage-stats/provider-usage-control', () => ({
  ProviderUsageControl: ({
    onCompact,
    busy,
    disabled,
  }: {
    onCompact?: () => void;
    busy?: boolean;
    disabled?: boolean;
  }) =>
    createElement(
      'button',
      { onClick: onCompact, disabled: !onCompact || busy || disabled },
      'Compact'
    ),
}));

describe('ChatInput file controls', () => {
  it('preserves the file-selection callback when unrelated input props change', () => {
    mocks.callbacks.length = 0;
    const container = document.createElement('div');
    const root = createRoot(container);
    const onSend = vi.fn();
    try {
      for (const placeholder of ['First', 'Second']) {
        flushSync(() =>
          root.render(
            <TooltipProvider>
              <ChatInput onSend={onSend} placeholder={placeholder} />
            </TooltipProvider>
          )
        );
      }
      expect(container.querySelector('textarea')?.getAttribute('enterkeyhint')).toBe('send');
      expect(mocks.callbacks).toHaveLength(2);
      expect(mocks.callbacks[1]).toBe(mocks.callbacks[0]);
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('keeps the quick-actions opener stable so keyboard shortcuts are not rebuilt', () => {
    mocks.quickActionOpeners.length = 0;
    const container = document.createElement('div');
    const root = createRoot(container);
    const onSend = vi.fn();
    try {
      for (const placeholder of ['First', 'Second']) {
        flushSync(() =>
          root.render(
            <TooltipProvider>
              <ChatInput onSend={onSend} placeholder={placeholder} />
            </TooltipProvider>
          )
        );
      }
      expect(mocks.quickActionOpeners).toHaveLength(2);
      expect(mocks.quickActionOpeners[0]).toBeTypeOf('function');
      expect(mocks.quickActionOpeners[1]).toBe(mocks.quickActionOpeners[0]);
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

it.each([false, true])('keeps the message field named while connecting (%s)', (disabled) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <TooltipProvider>
          <ChatInput onSend={vi.fn()} disabled={disabled} />
        </TooltipProvider>
      )
    );
    const textarea = container.querySelector('textarea');
    expect(textarea?.getAttribute('aria-label')).toBe('Message');
    expect(textarea?.getAttribute('placeholder')).toBe(
      disabled ? 'Connecting…' : 'Type a message…'
    );
  } finally {
    flushSync(() => root.unmount());
  }
});

it.each([
  { promptInFlight: false, label: 'Send message' },
  { promptInFlight: true, label: 'Queue message' },
])(
  'keeps queue wording separate from background work ($promptInFlight)',
  ({ promptInFlight, label }) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(
          <TooltipProvider>
            <ChatInput
              onSend={vi.fn()}
              onStop={vi.fn()}
              value="Next message"
              running
              promptInFlight={promptInFlight}
            />
          </TooltipProvider>
        )
      );
      expect(container.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
      expect(container.querySelector('[aria-label="Stop agent"]')).toBeNull();
    } finally {
      flushSync(() => root.unmount());
    }
  }
);

it.each([true, false])(
  'preserves composer input with a dedicated compact callback: %s',
  (hasCompactCallback) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const onSend = vi.fn();
    const onCompact = vi.fn();
    const onChange = vi.fn();
    const onAttachmentsChange = vi.fn();
    const capabilities: ChatBarCapabilities = {
      provider: 'CLAUDE',
      model: { enabled: false, options: [] },
      reasoning: { enabled: false, options: [] },
      thinking: { enabled: false },
      planMode: { enabled: false },
      attachments: { enabled: false, kinds: [] },
      slashCommands: { enabled: false },
      usageStats: { enabled: true, contextWindow: true },
      rewind: { enabled: false },
    };
    try {
      flushSync(() =>
        root.render(
          <TooltipProvider>
            {createElement(ChatInput, {
              onSend,
              onCompact: hasCompactCallback ? onCompact : undefined,
              onChange,
              onAttachmentsChange,
              capabilities,
              value: 'Keep my draft',
              tokenStats: createEmptyTokenStats(),
              attachments: [
                {
                  id: 'image-1',
                  name: 'image.png',
                  type: 'image/png',
                  data: 'abc',
                  size: 3,
                  contentType: 'image',
                },
              ],
            })}
          </TooltipProvider>
        )
      );
      const textarea = container.querySelector('textarea');
      if (!textarea) {
        throw new Error('Missing composer');
      }
      textarea.value = 'Keep my draft';
      const button = container.querySelector('button');
      if (!button) {
        throw new Error('Missing Compact button');
      }
      flushSync(() => button.click());
      expect(button.disabled).toBe(!hasCompactCallback);
      expect(onCompact).toHaveBeenCalledTimes(hasCompactCallback ? 1 : 0);
      expect(onSend).not.toHaveBeenCalled();
      expect(textarea.value).toBe('Keep my draft');
      expect(onChange).not.toHaveBeenCalled();
      expect(onAttachmentsChange).not.toHaveBeenCalled();
    } finally {
      flushSync(() => root.unmount());
    }
  }
);

it.each([{ running: true }, { stopping: true }, { pendingMessageCount: 1 }, { disabled: true }])(
  'passes running, stopping, queued and offline states to Compact: %j',
  (state) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(
          <TooltipProvider>
            <ChatInput
              onSend={vi.fn()}
              onCompact={vi.fn()}
              capabilities={{
                ...EMPTY_CHAT_BAR_CAPABILITIES,
                provider: 'CLAUDE',
                usageStats: { enabled: true, contextWindow: true },
              }}
              {...state}
            />
          </TooltipProvider>
        )
      );
      const compact = [...container.querySelectorAll('button')].find(
        (element) => element.textContent === 'Compact'
      );
      expect(compact?.disabled).toBe(true);
    } finally {
      flushSync(() => root.unmount());
    }
  }
);

it('keeps the saved account out of the composer while retaining usage controls', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <TooltipProvider>
          <ChatInput
            onSend={vi.fn()}
            codexAccountId="work"
            capabilities={{
              ...EMPTY_CHAT_BAR_CAPABILITIES,
              provider: 'CODEX',
              usageStats: { enabled: true, contextWindow: true },
            }}
          />
        </TooltipProvider>
      )
    );
    expect(container.querySelector('[aria-label^="Saved Codex account"]')).toBeNull();
    expect(container.textContent).not.toContain('Work');
    expect(container.textContent).toContain('Compact');
  } finally {
    flushSync(() => root.unmount());
  }
});
