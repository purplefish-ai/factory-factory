// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FollowLog } from './follow-log';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index}`).join('\n');

/** Renders the log; awaiting it also runs the follow hook's mutation callback. */
async function render(output: string | null, className?: string) {
  await act(async () => {
    root.render(
      <FollowLog output={output} emptyMessage="Waiting for output…" className={className} />
    );
    await Promise.resolve();
  });
  return container.firstElementChild as HTMLElement;
}

/** jsdom has no layout: a 100px view with 20px per line. */
function sizeLog(log: HTMLElement) {
  Object.defineProperty(log, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(log, 'scrollHeight', {
    configurable: true,
    get: () => Math.max(100, (log.textContent?.split('\n').length ?? 0) * 20),
  });
}

function userScrollTo(log: HTMLElement, top: number) {
  log.scrollTop = top;
  log.dispatchEvent(new Event('scroll'));
}

describe('FollowLog', () => {
  it('shows the placeholder in italics until output arrives', async () => {
    const log = await render(null);
    const text = log.querySelector('pre');
    expect(text?.textContent).toBe('Waiting for output…');
    expect(text?.className).toContain('italic');

    await render('');
    expect(log.querySelector('pre')?.textContent).toBe('Waiting for output…');

    await render('Connected!\n');
    expect(log.querySelector('pre')?.textContent).toBe('Connected!\n');
    expect(log.querySelector('pre')?.className).not.toContain('italic');
  });

  it('uses one wrapping monospace style, with caller sizing merged in', async () => {
    const log = await render('x', 'h-32 p-2');
    expect(log.className).toContain('font-mono');
    expect(log.className).toContain('text-xs');
    expect(log.className).toContain('overflow-auto');
    expect(log.className).toContain('h-32');
    // The caller's padding replaces the default rather than adding to it.
    expect(log.className).toContain('p-2');
    expect(log.className).not.toContain('p-4');
    expect(log.querySelector('pre')?.className).toContain('whitespace-pre-wrap');
  });

  it('follows output at the end, stops when the reader scrolls up, and resumes at the end', async () => {
    const log = await render(lines(10));
    sizeLog(log);

    await render(lines(20));
    expect(log.scrollTop).toBe(400);

    userScrollTo(log, 120);
    await render(lines(30));
    expect(log.scrollTop).toBe(120);

    userScrollTo(log, 500);
    await render(lines(40));
    expect(log.scrollTop).toBe(800);
  });

  it('starts a log that already has output at its end', async () => {
    // Size every element, so the log has its height when React attaches the follow ref.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return Math.max(100, (this.textContent?.split('\n').length ?? 0) * 20);
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 100,
    });
    try {
      const log = await render(lines(30));
      expect(log.scrollTop).toBe(600);
    } finally {
      // jsdom defines both on Element.prototype, which these shadowed.
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
      Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });
});
