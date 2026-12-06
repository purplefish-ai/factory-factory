import type { VirtualItem } from '@tanstack/react-virtual';
import type { TranscriptIntent, TranscriptPosition } from './transcript-scroll.types';

interface PositionEngine {
  options: { count: number; gap?: number; getItemKey: (index: number) => string | number | bigint };
  getVirtualItems(): VirtualItem[];
  getVirtualItemForOffset(offset: number): VirtualItem | undefined;
  scrollToIndex(index: number, options: { align: 'start'; behavior: 'instant' }): void;
  scrollToOffset(top: number, options: { behavior: 'instant' }): void;
  scrollToEnd(options: { behavior: 'instant' }): void;
  cancelScroll(): void;
}

export function captureTranscriptPosition(
  viewport: HTMLDivElement,
  engine: PositionEngine,
  intent: TranscriptIntent,
  anchorHeaderToContent = false
): TranscriptPosition {
  const top = Math.max(0, viewport.scrollTop);
  let row = engine.getVirtualItemForOffset(top);
  if (row && row.end <= top) {
    const next = engine.getVirtualItemForOffset(row.end + (engine.options.gap ?? 0));
    if (next && next.index !== row.index) {
      row = next;
    }
  }
  // The history header stays at index zero during a prepend. Anchoring it
  // would jump straight into the new page instead of keeping the old content.
  if (anchorHeaderToContent && row?.key === 'transcript:header') {
    row = engine.getVirtualItems().find((item) => item.index > 0 && item.size > 0) ?? row;
  }
  return {
    intent,
    top,
    left: Math.max(0, viewport.scrollLeft),
    ...(row && row.end > top ? { anchor: { key: String(row.key), offset: top - row.start } } : {}),
  };
}

/** Stages native commands, rather than repeatedly replacing index/offset targets. */
export function createTranscriptPositioner(
  viewport: HTMLDivElement,
  engine: PositionEngine,
  isMeasured: (key: string) => boolean,
  anchorHeaderToContent: () => boolean = () => false
) {
  let target: TranscriptPosition | null = null;
  let mounting: number | null = null;
  let written: number | null = null;
  const cancel = () => {
    engine.cancelScroll();
    target = null;
    mounting = null;
    written = null;
  };
  const scrollToEnd = () => {
    if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1) {
      engine.scrollToEnd({ behavior: 'instant' });
    }
  };
  const isEndMeasured = () => {
    const index = engine.options.count - 1;
    return index < 0 || isMeasured(String(engine.options.getItemKey(index)));
  };
  const readingTop = (position: TranscriptPosition) => {
    let top = position.top;
    const anchor = position.anchor;
    const index = anchor
      ? Array.from({ length: engine.options.count }, (_, i) => i).find(
          (i) => String(engine.options.getItemKey(i)) === anchor.key
        )
      : undefined;
    if (anchor && index !== undefined) {
      const row = engine.getVirtualItems().find((item) => item.index === index);
      if (!(row && isMeasured(anchor.key))) {
        if (mounting !== index) {
          engine.cancelScroll();
          engine.scrollToIndex(index, { align: 'start', behavior: 'instant' });
          mounting = index;
        }
        return null;
      }
      top = row.start + Math.min(anchor.offset, Math.max(0, row.size - 1));
    }
    return top;
  };
  const restore = (position: TranscriptPosition) => {
    if (target !== position) {
      cancel();
      target = position;
    }
    if (position.intent === 'following') {
      scrollToEnd();
      return {
        measured: isEndMeasured(),
        reached: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1,
      };
    }
    let top = readingTop(position);
    if (top === null) {
      return { measured: false, reached: false };
    }
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    // After a rewind the estimated extent may fit the viewport until the remaining rows mount.
    const atEstimatedEnd = top >= maxTop;
    top = Math.min(Math.max(0, top), maxTop);
    if (written === null || Math.abs(written - top) > 1) {
      engine.cancelScroll();
      engine.scrollToOffset(top, { behavior: 'instant' });
      viewport.scrollLeft = Math.min(
        Math.max(0, position.left),
        Math.max(0, viewport.scrollWidth - viewport.clientWidth)
      );
      written = top;
    }
    return {
      measured: !atEstimatedEnd || isEndMeasured(),
      reached: Math.abs(viewport.scrollTop - top) <= 1,
    };
  };
  return {
    restore,
    cancel,
    scrollToEnd,
    capture: (intent: TranscriptIntent) =>
      captureTranscriptPosition(viewport, engine, intent, anchorHeaderToContent()),
  };
}
