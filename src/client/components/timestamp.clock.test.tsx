// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Timestamp } from './timestamp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const start = Date.parse('2026-11-04T10:00:00.000Z');
const roots: ReturnType<typeof createRoot>[] = [];

function render(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

beforeEach(() => {
  vi.useFakeTimers({ now: start });
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('keeps a relative label current as time passes', () => {
  const container = render(<Timestamp value={start} format="relative" />);
  expect(container.textContent).toBe('now');
  act(() => {
    vi.advanceTimersByTime(7000);
  });
  expect(container.textContent).toBe('7 seconds ago');
  act(() => {
    vi.advanceTimersByTime(2 * 60_000);
  });
  expect(container.textContent).toBe('2 minutes ago');
});

it('runs one shared interval for every relative label and stops it when they unmount', () => {
  const setInterval = vi.spyOn(globalThis, 'setInterval');
  const clearInterval = vi.spyOn(globalThis, 'clearInterval');
  const container = render(
    <>
      <Timestamp value={start} format="relative" />
      <Timestamp value={start - 1000} format="relative" />
      <Timestamp value={start - 2000} format="relative" />
      <Timestamp value={start} format="datetime" />
    </>
  );
  expect(setInterval).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(container.textContent).toContain('10 seconds ago');
  for (const root of roots.splice(0)) {
    act(() => root.unmount());
  }
  expect(clearInterval).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('ticks slowly for an old label', () => {
  const setInterval = vi.spyOn(globalThis, 'setInterval');
  render(<Timestamp value={start - 3 * 86_400_000} format="relative" />);
  expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 60 * 60_000);
});
