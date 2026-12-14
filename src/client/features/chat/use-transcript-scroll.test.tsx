// @vitest-environment jsdom
import { type Virtualizer, type VirtualizerOptions } from '@tanstack/react-virtual';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScrollToBottom } from './chat-transcript';
import { createTranscriptPositioner } from './transcript-scroll-position';
import type { TranscriptScrollState } from './transcript-scroll.types';
import type { TranscriptHistoryControls } from './use-transcript-history';
import { requestRowKey, useTranscriptScroll } from './use-transcript-scroll';

// Keep the real engine's options and element cache, without mounting its own
// observers: these tests drive row measurements explicitly.
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-virtual')>();
  return {
    ...actual,
    useVirtualizer: (options: VirtualizerOptions<HTMLDivElement, HTMLDivElement>) => {
      const engine = useRef<Virtualizer<HTMLDivElement, HTMLDivElement> | null>(null);
      engine.current ??= new actual.Virtualizer(options);
      engine.current.setOptions(options);
      return engine.current;
    },
  };
});
vi.mock('./transcript-scroll-position', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./transcript-scroll-position')>();
  return { ...actual, createTranscriptPositioner: vi.fn(actual.createTranscriptPositioner) };
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

let root: Root;
let container: HTMLDivElement;
let viewport: HTMLDivElement;
let engine: Virtualizer<HTMLDivElement, HTMLDivElement>;
let width: number;
function buttonVisible() {
  return container.querySelector('button') !== null;
}

const scrollRender = vi.fn();
function Probe() {
  scrollRender();
  const scroll = useTranscriptScroll(viewport, ['row'], {
    identity: 'test',
    active: false,
    ready: true,
    initialIntent: 'reading',
    initialPosition: null,
  });
  engine = scroll.engine;
  return <ScrollToBottom viewport={viewport} jumpToLatest={scroll.jumpToLatest} />;
}

function KeysProbe({ keys }: { keys: string[] }) {
  scrollRender();
  ({ engine } = useTranscriptScroll(viewport, keys, {
    identity: 'keys',
    active: true,
    ready: true,
    initialIntent: 'reading',
    initialPosition: null,
  }));
  return null;
}

function row(height = 100) {
  const node = document.createElement('div');
  node.dataset.index = '0';
  Object.defineProperty(node, 'offsetHeight', { configurable: true, value: height });
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, height));
  viewport.appendChild(node);
  return node;
}

function measure(node: HTMLDivElement) {
  engine.options.measureElement(node, undefined, engine);
}

function measured() {
  const calls = vi.mocked(createTranscriptPositioner).mock.calls;
  const call = calls.at(-1);
  if (!call) {
    throw new Error('Expected a transcript positioner');
  }
  return call[2]('row');
}

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    }
  );
  width = 500;
  container = document.createElement('div');
  viewport = document.createElement('div');
  Object.defineProperty(viewport, 'clientWidth', { get: () => width });
  document.body.append(container, viewport);
  root = createRoot(container);
  await act(() => root.render(<Probe />));
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  viewport.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('requires a connected measurement for the current cached row node', () => {
  const node = row();
  expect(measured()).toBe(false);
  engine.elementsCache.set('row', node);
  expect(measured()).toBe(false);
  measure(node);
  expect(measured()).toBe(true);
  node.remove();
  expect(measured()).toBe(false);
});

it('does not let a late old-node measurement invalidate the replacement row', () => {
  const old = row();
  engine.elementsCache.set('row', old);
  measure(old);
  const replacement = row(200);
  engine.elementsCache.set('row', replacement);
  expect(measured()).toBe(false);
  measure(replacement);
  expect(measured()).toBe(true);
  measure(old);
  expect(measured()).toBe(true);
  old.remove();
  expect(measured()).toBe(true);
});

it('requires a new measurement after viewport width changes', () => {
  const node = row();
  engine.elementsCache.set('row', node);
  measure(node);
  expect(measured()).toBe(true);
  width = 300;
  expect(measured()).toBe(false);
  measure(node);
  expect(measured()).toBe(true);
});

it('waits for remeasurement when a mounted row changes height', () => {
  const node = row();
  engine.elementsCache.set('row', node);
  measure(node);
  vi.mocked(node.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, width, 200));
  expect(measured()).toBe(false);
  Object.defineProperty(node, 'offsetHeight', { value: 200 });
  measure(node);
  expect(measured()).toBe(true);
});

it('renders once per row append or replacement', async () => {
  await act(() => root.render(<KeysProbe keys={['a']} />));
  scrollRender.mockClear();
  await act(() => root.render(<KeysProbe keys={['a', 'b']} />));
  await act(() => root.render(<KeysProbe keys={['a', 'c']} />));
  expect(scrollRender).toHaveBeenCalledTimes(2);
});

it('keeps scroll button visibility changes local to the button', async () => {
  Object.defineProperty(viewport, 'clientHeight', { value: 200 });
  Object.defineProperty(viewport, 'scrollHeight', { value: 600 });
  scrollRender.mockClear();
  for (const top of [0, 400, 100, 400]) {
    viewport.scrollTop = top;
    await act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(buttonVisible()).toBe(top < 400);
  }
  expect(scrollRender).toHaveBeenCalledTimes(0);
});

it('tracks content below the viewport through scrolling and layout changes', async () => {
  let height = 200;
  let contentHeight = 200;
  Object.defineProperty(viewport, 'clientHeight', { get: () => height });
  Object.defineProperty(viewport, 'scrollHeight', { get: () => contentHeight });
  await act(() => root.render(<Probe />));
  expect(buttonVisible()).toBe(false);

  contentHeight = 600;
  await act(() => root.render(<Probe />));
  expect(buttonVisible()).toBe(true);

  viewport.scrollTop = 400;
  await act(() => viewport.dispatchEvent(new Event('scroll')));
  expect(buttonVisible()).toBe(false);

  viewport.scrollTop = 100;
  await act(() => viewport.dispatchEvent(new Event('scroll')));
  expect(buttonVisible()).toBe(true);

  height = 600;
  await act(() => root.render(<Probe />));
  expect(buttonVisible()).toBe(false);

  height = 200;
  viewport.scrollTop = 0;
  await act(() => root.render(<Probe />));
  expect(buttonVisible()).toBe(true);
  contentHeight = 200;
  await act(() => root.render(<Probe />));
  expect(buttonVisible()).toBe(false);
});

it('keeps virtualizer key callbacks stable until the row keys change', async () => {
  Object.defineProperty(viewport, 'clientHeight', { get: () => 400 });
  const keys = ['transcript:header', 'a'];
  await act(() => root.render(<KeysProbe keys={keys} />));
  const { getItemKey, rangeExtractor } = engine.options;
  expect(rangeExtractor({ startIndex: 1, endIndex: 1, overscan: 0, count: 2 })).toEqual([0, 1]);

  // Unrelated renders must not invalidate every cached row measurement.
  await act(() => root.render(<KeysProbe keys={keys} />));
  expect(engine.options.getItemKey).toBe(getItemKey);
  expect(engine.options.rangeExtractor).toBe(rangeExtractor);
  // Streamed content edits rebuild the keys array without changing its rows.
  await act(() => root.render(<KeysProbe keys={[...keys]} />));
  expect(engine.options.getItemKey).toBe(getItemKey);
  expect(engine.options.rangeExtractor).toBe(rangeExtractor);
  engine.resizeItem(1, 300);
  const measuredTotal = engine.getTotalSize();

  // A replaced row with the same count must not reuse the old row's size.
  await act(() => root.render(<KeysProbe keys={['transcript:header', 'b']} />));
  expect(engine.options.getItemKey).not.toBe(getItemKey);
  expect(engine.options.getItemKey(1)).toBe('b');
  expect(engine.getTotalSize()).toBe(measuredTotal - 300 + 80);

  await act(() => root.render(<KeysProbe keys={['b', 'c']} />));
  expect(
    engine.options.rangeExtractor({ startIndex: 1, endIndex: 1, overscan: 0, count: 2 })
  ).toEqual([1]);
});

let state: TranscriptScrollState | undefined;
function SendProbe({
  request,
  anchorHeaderToContent = false,
}: {
  request?: object;
  anchorHeaderToContent?: boolean;
}) {
  ({ state, engine } = useTranscriptScroll(
    viewport,
    ['row'],
    {
      identity: 'send',
      active: true,
      ready: true,
      initialIntent: 'reading',
      initialPosition: null,
      followRequest: request,
    },
    anchorHeaderToContent
  ));
  return null;
}

function stubAnimationFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  return () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) {
      callback(0);
    }
  };
}

it('resumes following on a send request, but preserves reading on ordinary renders', async () => {
  const flushFrame = stubAnimationFrames();
  Object.defineProperty(viewport, 'scrollHeight', { get: () => 1200 });
  Object.defineProperty(viewport, 'clientHeight', { get: () => 400 });
  await act(() => root.render(<SendProbe />));
  expect(state?.intent).toBe('reading');
  await act(() => root.render(<SendProbe />));
  expect(state?.intent).toBe('reading');
  const scrollToEnd = vi.spyOn(engine, 'scrollToEnd');
  const request = {};
  await act(() => root.render(<SendProbe request={request} />));
  expect(state?.intent).toBe('following');
  await act(flushFrame);
  expect(scrollToEnd).toHaveBeenCalledWith({ behavior: 'instant' });
  scrollToEnd.mockClear();
  await act(() => viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })));
  expect(state?.intent).toBe('reading');
  await act(() => root.render(<SendProbe request={request} />));
  expect(state?.intent).toBe('reading');
  await act(flushFrame);
  expect(scrollToEnd).not.toHaveBeenCalled();
  await act(() => root.render(<SendProbe request={{}} />));
  expect(state?.intent).toBe('following');
  await act(flushFrame);
  expect(scrollToEnd).toHaveBeenCalledWith({ behavior: 'instant' });
});

it('keeps the scroll controller active when history anchoring changes', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  Object.defineProperty(viewport, 'clientHeight', { get: () => 400 });
  await act(() => root.render(<SendProbe />));
  await act(() => root.render(<SendProbe anchorHeaderToContent />));
  await act(() => root.render(<SendProbe anchorHeaderToContent request={{}} />));
  expect(state?.intent).toBe('following');
});

it('finds the linked tool or recorded answer before falling back to the last agent result', () => {
  const anchor = { navigationKey: 'visit', requestId: 'question' };
  const result = { id: 'result', source: 'agent' as const, order: 2, timestamp: '2026-03-01' };
  const rows = [
    {
      id: 'sequence',
      type: 'tool_sequence' as const,
      pairedCalls: [{ id: 'call', name: 'ask', input: {}, status: 'pending' as const }],
    },
    result,
    { ...result, id: 'queued', source: 'user' as const },
  ];
  expect(requestRowKey(rows, { ...anchor, toolUseId: 'call' })).toBe('sequence');
  expect(requestRowKey(rows, anchor)).toBe('result');
  expect(
    requestRowKey([...rows, { ...result, id: 'newer' }], {
      navigationKey: 'visit',
      messageId: 'result',
    })
  ).toBe('result');
  expect(
    requestRowKey(
      [
        {
          ...result,
          id: 'answer',
          message: {
            type: 'question_response',
            questionResponse: {
              requestId: 'question',
              toolUseId: 'call',
              status: 'answered',
              questions: [],
            },
          },
        },
        ...rows,
      ],
      anchor
    )
  ).toBe('answer');
});

it('anchors only after hydration and only once per navigation, including repeated links', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  Object.defineProperty(viewport, 'clientHeight', { value: 400 });
  function Navigation({
    visit,
    ready = true,
    send,
  }: {
    visit: string;
    ready?: boolean;
    send?: object;
  }) {
    const result = { id: 'result', source: 'agent' as const, order: 2, timestamp: '2026-03-01' };
    ({ state } = useTranscriptScroll(
      viewport,
      ['result'],
      {
        identity: 'chat',
        active: true,
        ready,
        initialIntent: 'following',
        initialPosition: null,
        requestAnchor: { navigationKey: visit, requestId: 'request' },
        followRequest: send,
      },
      false,
      [result]
    ));
    return null;
  }
  await act(() => root.render(<Navigation visit="first" ready={false} />));
  expect(state?.intent).toBe('following');
  await act(() => root.render(<Navigation visit="first" />));
  expect(state?.intent).toBe('reading');
  const send = {};
  await act(() => root.render(<Navigation visit="first" send={send} />));
  expect(state?.intent).toBe('following');
  await act(() => root.render(<Navigation visit="first" send={send} />));
  expect(state?.intent).toBe('following');
  await act(() => root.render(<Navigation visit="second" send={send} />));
  expect(state?.intent).toBe('reading');
});

it.each([true, false])(
  'retries the same navigation before falling back when history is exhausted (found: %s)',
  async (found) => {
    const flushFrame = stubAnimationFrames();
    Object.defineProperty(viewport, 'clientHeight', { value: 400 });
    const loadOlder = vi.fn();
    const requestAnchor = { navigationKey: 'visit', messageId: 'older' };
    const latest = { id: 'latest', source: 'agent' as const, order: 2, timestamp: '2026-03-01' };
    const initial = [latest];
    const loaded = found ? [{ ...latest, id: 'older', order: 1 }, latest] : initial;
    function Navigation({ history }: { history: TranscriptHistoryControls }) {
      const rows = history.status === 'complete' ? loaded : initial;
      ({ state } = useTranscriptScroll(
        viewport,
        rows.map((item) => item.id),
        {
          identity: 'chat',
          active: true,
          ready: true,
          initialIntent: 'following',
          initialPosition: null,
          history,
          requestAnchor,
        },
        false,
        rows
      ));
      return null;
    }
    const renderHistory = (status: TranscriptHistoryControls['status']) =>
      act(() => root.render(<Navigation history={{ status, loadOlder, enabled: true }} />));
    await renderHistory('idle');
    expect(loadOlder).toHaveBeenCalledOnce();
    await renderHistory('loading');
    await renderHistory('error');
    expect(loadOlder).toHaveBeenCalledOnce();
    expect(state?.intent).toBe('following');
    await renderHistory('loading');
    await renderHistory('complete');
    expect(loadOlder).toHaveBeenCalledOnce();
    const positioner = vi.mocked(createTranscriptPositioner).mock.results.at(-1)?.value;
    const restore = vi
      .spyOn(positioner, 'restore')
      .mockReturnValue({ measured: true, reached: true });
    await act(flushFrame);
    expect(restore).toHaveBeenCalledWith(
      expect.objectContaining({ anchor: { key: found ? 'older' : 'latest', offset: 0 } })
    );
  }
);
