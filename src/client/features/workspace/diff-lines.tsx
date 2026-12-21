import { memo, type RefObject, useMemo } from 'react';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import { getDiffLineBackground, getDiffLinePrefix, getDiffLineTextColor } from '@/lib/diff/styles';
import type { LineTokenMap, SyntaxToken } from '@/lib/diff/syntax-highlight';
import type { DiffLine } from '@/lib/diff/types';
import { cn } from '@/lib/utils';
import type { ScrollState } from './scroll-state';
import { useDiffScroll } from './use-diff-scroll';
import './syntax-tokens.css';

interface SyntaxHighlightedContentProps {
  tokens: SyntaxToken[];
}

function SyntaxHighlightedContent({ tokens }: SyntaxHighlightedContentProps) {
  return (
    <>
      {tokens.map((token, i) => {
        const key = `${i}-${token.content.length}`;
        return (
          <span key={key} className={token.className}>
            {token.content}
          </span>
        );
      })}
    </>
  );
}

interface DiffLineProps {
  line: DiffLine;
  lineNumberWidth: number;
  tokens?: SyntaxToken[] | null;
  language: string;
  theme: 'dark' | 'light';
}

// Scrolling moves the wrappers. Only new or changed rows need to render their tokens.
const DiffLineComponent = memo(function DiffLineComponent({
  line,
  lineNumberWidth,
  tokens,
  language,
  theme,
}: DiffLineProps) {
  const bgColor = getDiffLineBackground(line.type);
  const prefix = getDiffLinePrefix(line.type);
  const hasTokens = tokens != null && tokens.length > 0;
  // When syntax tokens are available, let them control text color for code lines.
  // Header/hunk lines and lines without tokens use the standard diff text color.
  const textColor = hasTokens ? undefined : getDiffLineTextColor(line.type);

  return (
    <div className={cn('flex min-w-0 font-mono text-xs', bgColor)}>
      {/* Line numbers */}
      <div className="flex-shrink-0 flex text-muted-foreground border-r border-border select-none">
        <span
          className="box-content px-1 text-right border-r border-border tabular-nums"
          style={{ width: `${lineNumberWidth}ch` }}
        >
          {line.lineNumber?.old ?? ''}
        </span>
        <span
          className="box-content px-1 text-right tabular-nums"
          style={{ width: `${lineNumberWidth}ch` }}
        >
          {line.lineNumber?.new ?? ''}
        </span>
      </div>

      {/* Prefix — always uses diff text color */}
      <span
        className={cn('flex-shrink-0 w-4 text-center select-none', getDiffLineTextColor(line.type))}
      >
        {prefix}
      </span>

      {/* Content */}
      <pre
        className={cn('syntax-tokens min-w-0 flex-1 whitespace-pre-wrap break-all px-2', textColor)}
        data-syntax-theme={theme}
      >
        {hasTokens ? (
          <code className={`language-${language}`}>
            <SyntaxHighlightedContent tokens={tokens} />
          </code>
        ) : (
          line.content
        )}
      </pre>
    </div>
  );
});

export interface DiffLinesProps {
  lines: DiffLine[];
  lineNumberWidth: number;
  tokenMap: LineTokenMap | null;
  /** Selects the One Light/One Dark token colors; tokens carry only class names. */
  theme: 'dark' | 'light';
  language: string;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  scrollState?: ScrollState | null;
  onScrollStateChange?: (state: ScrollState) => void;
}

/** Render small diffs normally; measure only visible rows in large, wrapping diffs. */
export function DiffLines({
  lines,
  lineNumberWidth,
  tokenMap,
  theme,
  language,
  scrollContainerRef,
  scrollState,
  onScrollStateChange,
}: DiffLinesProps) {
  const { virtualizer, virtualized, measurementVersion } = useDiffScroll({
    lines,
    scrollContainerRef,
    scrollState,
    onScrollStateChange,
  });

  const smallRows = useMemo(
    () =>
      virtualized
        ? []
        : withOccurrenceKeys(lines, (line) =>
            JSON.stringify([line.type, line.lineNumber?.old, line.lineNumber?.new, line.content])
          ),
    [lines, virtualized]
  );

  if (!virtualized) {
    return smallRows.map(({ item: line, key }, index) => (
      <DiffLineComponent
        key={key}
        line={line}
        lineNumberWidth={lineNumberWidth}
        tokens={tokenMap?.get(index)}
        language={language}
        theme={theme}
      />
    ));
  }

  return (
    <div style={{ height: virtualizer.getTotalSize(), width: '100%', position: 'relative' }}>
      {virtualizer.getVirtualItems().map((row) => {
        const line = lines[row.index];
        if (!line) {
          return null;
        }
        return (
          <div
            key={`${measurementVersion}-${row.key}`}
            data-index={row.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${row.start}px)`,
            }}
          >
            <DiffLineComponent
              line={line}
              lineNumberWidth={lineNumberWidth}
              tokens={tokenMap?.get(row.index)}
              language={language}
              theme={theme}
            />
          </div>
        );
      })}
    </div>
  );
}
