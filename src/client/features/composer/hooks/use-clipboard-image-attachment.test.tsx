// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageAttachment } from '@/lib/chat-protocol';
import { usePasteDropHandler } from './use-paste-drop-handler';

const { showError } = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: showError } }));

const existing: MessageAttachment = {
  id: 'existing',
  name: 'existing.txt',
  type: 'text/plain',
  size: 4,
  data: 'note',
  contentType: 'text',
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let clipboard: EventTarget & { read: ReturnType<typeof vi.fn> };

function Composer({ disabled = false, enabled = true }: { disabled?: boolean; enabled?: boolean }) {
  const [attachments, setAttachments] = useState([existing]);
  const { clipboardImage, handlePaste } = usePasteDropHandler({
    setAttachments,
    disabled,
    clipboardImageEnabled: enabled,
  });
  return (
    <>
      <textarea defaultValue="Draft text" onPaste={handlePaste} />
      {clipboardImage.suggested && (
        <button type="button" onClick={clipboardImage.dismiss}>
          Dismiss
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          void clipboardImage.paste?.();
        }}
      >
        Paste image
      </button>
      <output>{attachments.map((item) => item.contentType).join(', ')}</output>
    </>
  );
}

async function clipboardChanged(types: string[], changeId: bigint) {
  await act(() => {
    clipboard.dispatchEvent(Object.assign(new Event('clipboardchange'), { types, changeId }));
  });
}

function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find(
    (item) => item.textContent === label
  );
  if (!button) {
    throw new Error(`Missing button: ${label}`);
  }
  button.click();
}

function clipboardItems() {
  return [
    {
      types: ['image/png'],
      getType: async () => new Blob(['image'], { type: 'image/png' }),
    },
  ];
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clipboard = Object.assign(new EventTarget(), { read: vi.fn() });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  showError.mockClear();
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.unstubAllGlobals();
});

describe('composer clipboard image action', () => {
  it('offers an image without reading it and appends it once to the draft on tap', async () => {
    clipboard.read.mockResolvedValue(clipboardItems());
    await act(() => root.render(<Composer />));
    await clipboardChanged(['image/png'], 1n);
    expect(host.textContent).toContain('Dismiss');
    expect(clipboard.read).not.toHaveBeenCalled();

    await act(() => {
      click('Paste image');
      click('Paste image');
    });
    expect(clipboard.read).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector('output')?.textContent).toBe('text, image');
    });
    expect(host.querySelector('textarea')?.value).toBe('Draft text');
    expect(host.textContent).not.toContain('Dismiss');
  });

  it('keeps a dismissed image hidden until the clipboard changes again', async () => {
    await act(() => root.render(<Composer />));
    await clipboardChanged(['image/png'], 1n);
    await act(() => click('Dismiss'));
    await clipboardChanged(['image/png'], 1n);
    expect(host.textContent).not.toContain('Dismiss');

    await clipboardChanged(['image/png'], 2n);
    expect(host.textContent).toContain('Dismiss');
    await clipboardChanged(['text/plain'], 3n);
    expect(host.textContent).not.toContain('Dismiss');
    expect(clipboard.read).not.toHaveBeenCalled();
  });

  it('uses the native paste when it arrives during a clipboard read', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof clipboardItems>>();
    clipboard.read.mockReturnValueOnce(pending.promise);
    await act(() => root.render(<Composer />));
    await clipboardChanged(['image/png'], 1n);
    await act(() => click('Paste image'));

    const file = new File(['native image'], 'screenshot.png', { type: 'image/png' });
    const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: {
        items: [{ kind: 'file', type: file.type, getAsFile: () => file }],
      },
    });
    await act(() => {
      host.querySelector('textarea')?.dispatchEvent(event);
      pending.resolve(clipboardItems());
    });

    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector('output')?.textContent).toBe('text, image');
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it('consumes the suggestion when an untyped native paste recovers a clipboard image', async () => {
    clipboard.read.mockResolvedValue(clipboardItems());
    await act(() => root.render(<Composer />));
    await clipboardChanged(['image/png'], 1n);
    expect(host.textContent).toContain('Dismiss');

    const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
      clipboardData: { items: [{ kind: 'file', type: '', getAsFile: () => null }] },
    });
    await act(() => {
      host.querySelector('textarea')?.dispatchEvent(event);
    });

    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector('output')?.textContent).toBe('text, image');
    });
    expect(host.textContent).not.toContain('Dismiss');
    expect(showError).not.toHaveBeenCalled();
  });

  it('does not restore a stale image offer after attachment support returns', async () => {
    await act(() => root.render(<Composer />));
    await clipboardChanged(['image/png'], 1n);
    expect(host.textContent).toContain('Dismiss');

    await act(() => root.render(<Composer enabled={false} />));
    await clipboardChanged(['text/plain'], 2n);
    await act(() => root.render(<Composer />));
    expect(host.textContent).not.toContain('Dismiss');
  });

  it('ignores a clipboard read that finishes after the composer is disabled', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof clipboardItems>>();
    clipboard.read.mockReturnValueOnce(pending.promise);
    await act(() => root.render(<Composer />));
    await act(() => click('Paste image'));

    await act(() => root.render(<Composer disabled />));
    await act(() => pending.resolve(clipboardItems()));
    expect(host.querySelector('output')?.textContent).toBe('text');
    expect(showError).not.toHaveBeenCalled();
  });

  it('reports an unavailable image and keeps existing attachments', async () => {
    clipboard.read.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    await act(() => root.render(<Composer />));
    await act(async () => click('Paste image'));
    expect(showError).toHaveBeenCalledWith(expect.stringContaining('file picker'));
    expect(host.querySelector('output')?.textContent).toBe('text');
  });
});
