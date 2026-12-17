// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestRoot, type TestRoot } from '@/test-utils/react-root';
import replay from './streamdown-markdown.stories';

const StreamingReplay = replay.component;
let root: TestRoot;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.useFakeTimers();
  root = createTestRoot();
  container = root.container;
});

afterEach(async () => {
  await root.cleanup(() => {
    vi.useRealTimers();
  });
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const render = () =>
  act(() =>
    root.render(
      <StreamingReplay content={'0123456789'.repeat(10)} chunks={[1, 2, 3, 4]} snapshotMs={100} />
    )
  );
const status = () => container.querySelector('[aria-live="off"]')?.textContent;
const click = (label: string) =>
  act(() => {
    const button = [...container.querySelectorAll('button')].find(
      (node) => node.textContent === label
    );
    expect(button).toBeDefined();
    button?.click();
  });

it('restarts the burst pattern and snapshot clock during playback', async () => {
  await render();
  await advance(75);
  expect(status()).toContain('6 received');
  await click('Restart');
  expect(status()).toContain('0 received');
  await advance(25);
  expect(status()).toContain('1 received');
  expect(status()).toContain('0 rendered');
  await advance(75);
  expect(status()).toContain('10 rendered');
});

it('resumes from the same burst position after a pause', async () => {
  await render();
  await advance(50);
  expect(status()).toContain('3 received');
  await click('Pause');
  await advance(200);
  expect(status()).toContain('3 received');
  await click('Resume');
  await advance(25);
  expect(status()).toContain('6 received');
});

it('finishes immediately and can restart a completed replay', async () => {
  await render();
  await click('Finish now');
  expect(status()).toContain('100 received · 100 rendered · Complete');
  const panes = [...container.querySelectorAll('section > div')];
  expect(panes.map((pane) => pane.textContent)).toEqual(['0123456789'.repeat(10)]);
  await click('Restart');
  expect(status()).toContain('0 received · 0 rendered · Streaming');
});

it('replays word fades after restarting a previously streamed response', async () => {
  await render();
  await advance(100);
  expect(
    container
      .querySelector<HTMLElement>('[data-sd-animate]')
      ?.style.getPropertyValue('--sd-duration')
  ).toBe('120ms');
  await click('Finish now');
  await click('Restart');
  await advance(100);
  expect(
    container
      .querySelector<HTMLElement>('[data-sd-animate]')
      ?.style.getPropertyValue('--sd-duration')
  ).toBe('120ms');
});
