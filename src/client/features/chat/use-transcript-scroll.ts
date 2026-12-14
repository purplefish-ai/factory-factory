import {
  defaultRangeExtractor,
  elementScroll,
  measureElement,
  type Range,
  useVirtualizer,
  type Virtualizer,
} from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { extractToolInfo, type GroupedMessageItem, isToolSequence } from '@/lib/chat-protocol';
import {
  createTranscriptScrollController,
  type TranscriptScrollController,
} from './transcript-scroll-controller';
import { isNativeCompensation, observeTranscriptScroll } from './transcript-scroll-events';
import { createTranscriptPositioner } from './transcript-scroll-position';
import type {
  TranscriptPosition,
  TranscriptScrollOptions,
  TranscriptScrollState,
} from './transcript-scroll.types';

const ESTIMATED_ROW_HEIGHT = 80;
const ROW_GAP = 8;
const PADDING_END = 16;

interface Measurement {
  width: number;
  height: number;
}

function sameKeys(left: string[], right: string[]) {
  return left.length === right.length && left.every((key, index) => right[index] === key);
}

// A one-entry cache per transcript. This only reuses equal immutable arrays.
// Eviction (including by an abandoned render) can cost a cache hit, but each
// getItemKey callback still closes over the keys for its own render.
function createRowKeySelector() {
  let cached: string[] = [];
  return (keys: string[]) => {
    if (cached !== keys && !sameKeys(cached, keys)) {
      cached = keys;
    }
    return cached;
  };
}

// Pending forms live above the composer. Link the transcript to their tool,
// a recorded answer, or the last agent result when the request has expired.
export function requestRowKey(
  messages: readonly GroupedMessageItem[],
  { requestId, toolUseId, messageId }: NonNullable<TranscriptScrollOptions['requestAnchor']>
) {
  let latest: string | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const item = messages[index];
    if (!item) {
      continue;
    }
    if (messageId && item.id === messageId) {
      return item.id;
    }
    if (isToolSequence(item)) {
      if (toolUseId && item.pairedCalls.some((call) => call.id === toolUseId)) {
        return item.id;
      }
      latest ??= item.id;
    } else if (item.source === 'agent') {
      const message = item.message;
      if (
        (message?.type === 'question_response' &&
          message.questionResponse.requestId === requestId) ||
        (toolUseId && message && extractToolInfo(message)?.id === toolUseId)
      ) {
        return item.id;
      }
      latest ??= item.id;
    }
  }
  return latest;
}

export function useTranscriptScroll(
  viewport: HTMLDivElement | null,
  keys: string[],
  options: TranscriptScrollOptions,
  anchorHeaderToContent = false,
  messages: readonly GroupedMessageItem[] = []
) {
  const headerAnchoring = useLatestRef(anchorHeaderToContent);
  const latest = useLatestRef(options);
  const controller = useRef<TranscriptScrollController | null>(null);
  const observer = useRef<ReturnType<typeof observeTranscriptScroll> | null>(null);
  // Virtual rows are replaced as they leave the window. Keep their measurements
  // weakly so bookkeeping does not retain detached row DOM for the whole chat.
  const measurements = useRef(new WeakMap<HTMLDivElement, Measurement>());
  const committedTotal = useRef(-1);
  const livePosition = useRef<TranscriptPosition | null>(null);
  const [initialPositionResolved, setInitialPositionResolved] = useState(false);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [state, setState] = useState<TranscriptScrollState>({
    intent: options.initialIntent,
    phase: 'suspended',
  });
  const stateRef = useRef(state);
  const enabled =
    options.active &&
    options.ready &&
    !!viewport &&
    viewport.clientWidth > 0 &&
    (dimensions.height > 0 || viewport.clientHeight > 0);

  // Installed before the engine's layout effect registers its scroll listener.
  useLayoutEffect(() => {
    const engine = engineRef.current;
    if (!(viewport && engine)) {
      return;
    }
    const measured = (key: string) => {
      const node = engine.elementsCache.get(key);
      const entry = node && measurements.current.get(node);
      return (
        !!node &&
        !!entry &&
        node.isConnected &&
        entry.width === viewport.clientWidth &&
        Math.abs(entry.height - node.getBoundingClientRect().height) <= 1
      );
    };
    const positioner = createTranscriptPositioner(
      viewport,
      engine,
      measured,
      () => headerAnchoring.current
    );
    const current = createTranscriptScrollController({
      initialIntent: latest.current.initialIntent,
      port: {
        cancelPositioning: positioner.cancel,
        scrollToEnd: positioner.scrollToEnd,
        capturePosition: positioner.capture,
        restorePosition: (position) =>
          committedTotal.current === engine.getTotalSize()
            ? positioner.restore(position)
            : { measured: false, reached: false },
        requestFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (handle) => cancelAnimationFrame(handle),
      },
      onChange: (next) => {
        const previous = stateRef.current;
        if (previous.intent === next.intent && previous.phase === next.phase) {
          return;
        }
        stateRef.current = next;
        if (next.phase === 'ready') {
          setInitialPositionResolved(true);
        }
        setState(next);
      },
      onPositionChange: (position) => {
        livePosition.current = position;
        latest.current.onPositionChange?.(position);
      },
      onRestoreStalled: () => setInitialPositionResolved(true),
    });
    controller.current = current;
    const events = observeTranscriptScroll(viewport, current);
    observer.current = events;
    let width = viewport.clientWidth;
    let height = viewport.clientHeight;
    const resize = new ResizeObserver(() => {
      const next = { width: viewport.clientWidth, height: viewport.clientHeight };
      if (next.width === width && next.height === height) {
        return;
      }
      width = next.width;
      height = next.height;
      setDimensions(next);
      current.layoutChanged();
      current.measurementReady();
    });
    resize.observe(viewport);
    return () => {
      current.dispose();
      events.dispose();
      resize.disconnect();
      controller.current = null;
      observer.current = null;
      measurements.current = new WeakMap();
    };
  }, [viewport]);

  // The virtualizer rebuilds every row measurement whenever `getItemKey` or
  // `rangeExtractor` change identity. Tie them to the row key values so
  // unrelated renders and streamed content edits keep the cache, while a new
  // row structure still invalidates it.
  const selectRowKeys = useMemo(createRowKeySelector, []);
  const rowKeys = useMemo(() => selectRowKeys(keys), [selectRowKeys, keys]);
  const getItemKey = useCallback(
    (index: number) => rowKeys[index] ?? `missing-${index}`,
    [rowKeys]
  );
  const leadingHeader = rowKeys[0] === 'transcript:header';
  // The stable history row already contributes one gap before content.
  const paddingStart = leadingHeader && anchorHeaderToContent ? 8 : 16;
  const initialOffset = () => {
    if (!viewport || initialPositionResolved || rowKeys.length === 0) {
      return 0;
    }
    const rowStride = ESTIMATED_ROW_HEIGHT + ROW_GAP;
    const maxOffset = Math.max(
      0,
      paddingStart + rowKeys.length * rowStride - ROW_GAP + PADDING_END - viewport.clientHeight
    );
    // An already mounted transcript can hydrate again with a newer reading anchor.
    const initialPosition = livePosition.current ?? options.initialPosition;
    const { initialIntent } = options;
    if ((initialPosition?.intent ?? initialIntent) === 'following') {
      return maxOffset;
    }
    const anchor = initialPosition?.anchor;
    const index = anchor ? rowKeys.indexOf(anchor.key) : -1;
    const offset =
      anchor && index >= 0
        ? paddingStart + index * rowStride + anchor.offset
        : (initialPosition?.top ?? 0);
    return Math.max(0, Math.min(offset, maxOffset));
  };
  // A banner/image can resize while scrolled out of view. Keep this one
  // leading row measured so its size and native compensation stay current.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      return leadingHeader && indexes[0] !== 0 ? [0, ...indexes] : indexes;
    },
    [leadingHeader]
  );
  const engine = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rowKeys.length,
    getScrollElement: () => viewport,
    getItemKey,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 5,
    paddingStart,
    paddingEnd: PADDING_END,
    gap: ROW_GAP,
    initialOffset,
    rangeExtractor,
    anchorTo: 'start',
    followOnAppend: false,
    // Native compensation can synchronously render more measured rows. Deliver
    // resize batches in the next frame rather than re-entering an RO cycle.
    useAnimationFrameWithResizeObserver: true,
    enabled,
    scrollToFn: (offset, scrollOptions, instance) => {
      const write = () => elementScroll(offset, scrollOptions, instance);
      if (observer.current) {
        observer.current.write(write, isNativeCompensation(scrollOptions));
      } else {
        write();
      }
    },
    measureElement: (node, entry, instance) => {
      const height = measureElement(node, entry, instance);
      const previous = measurements.current.get(node);
      if (height > 0 && node.isConnected && viewport && viewport.clientWidth > 0) {
        const fresh = previous?.width !== viewport.clientWidth || previous.height !== height;
        measurements.current.set(node, { width: viewport.clientWidth, height });
        if (fresh) {
          controller.current?.measurementReady();
        }
      }
      return height;
    },
  });
  // Read by the viewport effect above, which must be installed before the engine's.
  const engineRef = useLatestRef<Virtualizer<HTMLDivElement, HTMLDivElement> | null>(engine);
  // Reading anchors skip the history header, even while it overlaps the viewport.
  // Compensate its collapse after paging so the anchored content stays in place.
  engine.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, instance) =>
    item.end <= (instance.scrollOffset ?? 0) + 1 ||
    (headerAnchoring.current &&
      item.key === 'transcript:header' &&
      stateRef.current.intent === 'reading' &&
      delta < 0);
  const totalSize = engine.getTotalSize();

  useLayoutEffect(() => {
    if (!options.ready) {
      setInitialPositionResolved(false);
    }
    const current = controller.current;
    if (!(current && viewport)) {
      return;
    }
    if (enabled) {
      current.activate(latest.current.initialPosition);
    } else {
      current.suspend();
    }
    return () => current.suspend();
  }, [enabled, options.ready, viewport]);

  const previousLayout = useRef<{
    keys: string[];
    size: number;
    width: number;
    height: number;
  } | null>(null);
  useLayoutEffect(() => {
    committedTotal.current = totalSize;
    const previous = previousLayout.current;
    const width = viewport?.clientWidth ?? 0;
    const height = viewport?.clientHeight ?? 0;
    previousLayout.current = { keys: rowKeys, size: totalSize, width, height };
    if (!enabled) {
      return;
    }
    const changedKeys = previous?.keys !== rowKeys;
    if (
      changedKeys &&
      livePosition.current &&
      stateRef.current.phase === 'ready' &&
      !previous?.keys.every((key, index) => rowKeys[index] === key)
    ) {
      controller.current?.structureChanged(livePosition.current);
    }
    if (
      changedKeys ||
      previous?.size !== totalSize ||
      previous.width !== width ||
      previous.height !== height
    ) {
      controller.current?.layoutChanged();
      controller.current?.measurementReady();
    }
  });
  const anchoredNavigation = useRef<string | null>(null);
  const { requestAnchor, history } = options;
  useLayoutEffect(() => {
    if (!enabled || !requestAnchor || anchoredNavigation.current === requestAnchor.navigationKey) {
      return;
    }
    const key = requestRowKey(messages, requestAnchor);
    // An inferred action links to a specific reply. Wait for older pages before
    // falling back to the latest row when the source has disappeared.
    if (
      requestAnchor.messageId &&
      key !== requestAnchor.messageId &&
      messages.length &&
      history &&
      history.enabled !== false &&
      (history.status === 'idle' || history.status === 'loading')
    ) {
      if (history.status === 'idle') {
        history.loadOlder();
      }
      return;
    }
    anchoredNavigation.current = requestAnchor.navigationKey;
    if (key) {
      controller.current?.jumpToMessage(key);
    } else {
      controller.current?.jumpToLatest();
    }
  }, [enabled, requestAnchor, messages, history]);

  const handledFollowRequest = useRef(options.followRequest);
  useLayoutEffect(() => {
    if (!enabled || handledFollowRequest.current === options.followRequest) {
      return;
    }
    handledFollowRequest.current = options.followRequest;
    if (options.followRequest) {
      controller.current?.jumpToLatest();
    }
  }, [enabled, options.followRequest]);

  return {
    engine,
    totalSize,
    state,
    initialPositionResolved,
    jumpToLatest: () => controller.current?.jumpToLatest(),
    jumpToMessage: (key: string) => controller.current?.jumpToMessage(key),
  };
}
