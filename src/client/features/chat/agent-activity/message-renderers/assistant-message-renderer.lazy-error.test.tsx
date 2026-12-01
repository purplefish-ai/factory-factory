// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AgentMessage } from '@/lib/chat-protocol';
import { A2UI_BASIC_CATALOG_ID } from '@/shared/acp-protocol/protocol/widget-surface';
import { AssistantMessageRenderer } from './assistant-message-renderer';

const chunk = vi.hoisted(() => ({
  fail: true,
  attempts: 0,
  retryFinished: Promise.withResolvers<void>(),
}));
vi.mock('./widget-surface-renderer', async (importOriginal) => {
  chunk.attempts++;
  if (chunk.fail) {
    throw new Error('Widget chunk unavailable');
  }
  try {
    return await importOriginal();
  } finally {
    chunk.retryFinished.resolve();
  }
});

function widgetMessage(id: string, text: string): AgentMessage {
  return {
    type: 'widget_surface',
    widget: {
      publicationId: id,
      fallback: `Fallback for ${id}`,
      surface: {
        version: '1.0',
        createSurface: {
          surfaceId: id,
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [{ id: 'root', component: 'Text', text }],
        },
      },
    },
  };
}

it('keeps a failed widget readable and retries the lazy chunk for the next widget', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const reportError = vi.fn();
  vi.stubGlobal('reportError', reportError);
  const container = document.createElement('div');
  const root = createRoot(container, { onCaughtError: () => undefined });
  const first = widgetMessage('first-widget', 'First widget');
  const second = widgetMessage('second-widget', 'Second widget');
  try {
    await act(() => root.render(<AssistantMessageRenderer key="first" message={first} />));
    await act(() => vi.dynamicImportSettled());
    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError.mock.calls[0]?.[0]).toHaveProperty(
      'cause.cause.message',
      expect.any(String)
    );
    expect(container.textContent).toBe('Fallback for first-widget');
    expect(chunk.attempts).toBe(1);

    chunk.fail = false;
    await act(() =>
      root.render([
        <AssistantMessageRenderer key="first" message={first} />,
        <AssistantMessageRenderer key="second" message={second} />,
      ])
    );
    await act(async () => {
      // Vitest can report settled imports before the async mock starts importOriginal.
      await chunk.retryFinished.promise;
      await vi.dynamicImportSettled();
    });
    expect(container.textContent).toContain('Second widget');
    expect(container.textContent).toContain('Fallback for first-widget');
    expect(chunk.attempts).toBe(2);
    expect(reportError).toHaveBeenCalledOnce();
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
