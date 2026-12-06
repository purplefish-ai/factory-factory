// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CopyCommandButton } from './copy-command-button';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const writeText = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

it('copies the command and announces it politely, since the label swap alone is silent', async () => {
  act(() => root.render(<CopyCommandButton command="aws sso login --profile prod" />));
  const status = container.querySelector('[role="status"]');
  expect(status?.textContent).toBe('');
  await act(async () => container.querySelector('button')?.click());
  expect(writeText).toHaveBeenCalledWith('aws sso login --profile prod');
  expect(status?.textContent).toBe('Command copied');
  expect(container.querySelector('button')?.textContent).toContain('Copied');
});

it('does not throw when the clipboard is unavailable', async () => {
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  act(() => root.render(<CopyCommandButton command="x" />));
  await act(async () => container.querySelector('button')?.click());
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
});
