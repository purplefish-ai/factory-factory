import type { Virtualizer } from '@tanstack/react-virtual';
import type { ReactNode } from 'react';
import { type GroupedMessageItem, isToolSequence } from '@/lib/chat-protocol';

interface Props {
  engine: Virtualizer<HTMLDivElement, HTMLDivElement>;
  totalSize: number;
  positioningInitialRows?: boolean;
  contentClassName?: string;
  itemAt?: (index: number) => GroupedMessageItem | undefined;
  content: (index: number) => ReactNode;
}

export function MeasuredTranscriptRows({
  engine,
  totalSize,
  positioningInitialRows,
  contentClassName,
  itemAt,
  content,
}: Props) {
  return (
    <div
      style={{
        height: totalSize,
        position: 'relative',
        width: '100%',
        // Keep layout measurable while the first virtual window settles.
        visibility: positioningInitialRows ? 'hidden' : undefined,
      }}
    >
      {engine.getVirtualItems().map((row) => {
        const item = itemAt?.(row.index);
        return (
          <div
            key={row.key}
            ref={engine.measureElement}
            data-index={row.index}
            data-transcript-key={row.key}
            data-tool-sequence={item && isToolSequence(item) ? 'true' : undefined}
            className="px-4 min-w-0"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${row.start}px)`,
            }}
          >
            <div className={contentClassName}>{content(row.index)}</div>
          </div>
        );
      })}
    </div>
  );
}
