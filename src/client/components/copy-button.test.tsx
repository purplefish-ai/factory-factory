// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CopyButton } from './copy-button';

const roots: ReturnType<typeof createRoot>[] = [];

function render(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<TooltipProvider delayDuration={0}>{element}</TooltipProvider>));
  return container;
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  Reflect.deleteProperty(navigator, 'clipboard');
  document.body.replaceChildren();
});

it('copies the text, shows Copied and announces the copy', async () => {
  const writeText = stubClipboard();
  const container = render(
    <CopyButton text="token-123" label="Copy message" announcement="Message copied" />
  );
  const button = container.querySelector('button');
  const status = container.querySelector('[role="status"]');
  expect(button?.textContent).toBe('Copy message');
  expect(status?.textContent).toBe('');

  await act(async () => {
    button?.click();
    await Promise.resolve();
  });

  expect(writeText).toHaveBeenCalledWith('token-123');
  expect(button?.textContent).toBe('Copied');
  expect(status?.textContent).toBe('Message copied');
  expect(status?.className).toContain('sr-only');
});

it('changes the announcement on a repeat copy so it is read again', async () => {
  stubClipboard();
  const container = render(
    <CopyButton text="token-123" label="Copy message" announcement="Message copied" />
  );
  const button = container.querySelector('button');
  const status = container.querySelector('[role="status"]');
  const copyOnce = () =>
    act(async () => {
      button?.click();
      await Promise.resolve();
    });

  await copyOnce();
  const first = status?.textContent;
  await copyOnce();

  expect(first).toBe('Message copied');
  expect(status?.textContent).not.toBe(first);
  expect(status?.textContent?.trim()).toBe('Message copied');
});

it('renders an icon-only IconButton named by its label, then by its copied label', async () => {
  stubClipboard();
  const container = render(
    <CopyButton display="icon" text="stack" label="Copy error" copiedLabel="Error copied" />
  );
  const button = container.querySelector('button');
  expect(button?.getAttribute('aria-label')).toBe('Copy error');
  expect(button?.dataset.size).toBe('icon-sm');
  expect(button?.textContent).toBe('');

  await act(async () => {
    button?.click();
    await Promise.resolve();
  });

  expect(button?.getAttribute('aria-label')).toBe('Error copied');
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Copied to the clipboard');
});
