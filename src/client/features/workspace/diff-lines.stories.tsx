import type { Meta, StoryObj } from '@storybook/react';
import { type RefObject, useRef, useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { calculateLineNumberWidth, parseDetailedDiff } from '@/lib/diff/parse';
import type { DiffLine } from '@/lib/diff/types';
import { DiffLines } from './diff-lines';
import type { ScrollState } from './scroll-state';
import { useDiffHighlighting } from './use-diff-highlighting';

// Manual visual check: check the last line, resize a wrapped diff and toggle
// themes. In Restored Wrapped Position, hide/show and narrow/widen keep row 500
// and its intra-row offset; clicking right after showing, then hiding and
// showing again, keeps the saved anchor; wheel, touch, keyboard and scrollbar
// dragging take over without snapping back.

function DiffStoryContent({
  lines,
  theme,
  saved,
}: {
  lines: DiffLine[];
  theme: 'dark' | 'light';
  saved: RefObject<ScrollState | null>;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const tokens = useDiffHighlighting(lines, 'typescript');
  return (
    <div
      ref={viewport}
      className="h-[480px] w-full max-w-4xl overflow-auto border rounded-md bg-background text-foreground"
    >
      <DiffLines
        lines={lines}
        lineNumberWidth={calculateLineNumberWidth(lines)}
        tokenMap={tokens}
        theme={theme}
        language="typescript"
        scrollContainerRef={viewport}
        scrollState={saved.current}
        onScrollStateChange={(state) => {
          saved.current = state;
        }}
      />
    </div>
  );
}

function DiffStory({
  lines,
  theme = 'light',
  initialScrollState = null,
}: {
  lines: DiffLine[];
  theme?: 'dark' | 'light';
  initialScrollState?: ScrollState | null;
}) {
  const saved = useRef<ScrollState | null>(initialScrollState);
  const [visible, setVisible] = useState(true);
  const [narrow, setNarrow] = useState(false);
  return (
    <div className="space-y-2">
      <Button variant="outline" onClick={() => setVisible((value) => !value)}>
        {visible ? 'Hide diff' : 'Show diff'}
      </Button>
      <Button variant="outline" onClick={() => setNarrow((value) => !value)}>
        {narrow ? 'Widen diff' : 'Narrow diff'}
      </Button>
      <div style={{ width: narrow ? 360 : 800, maxWidth: '100%' }}>
        {visible && <DiffStoryContent lines={lines} theme={theme} saved={saved} />}
      </div>
    </div>
  );
}

const meta = {
  title: 'Workspace/DiffLines',
  component: DiffStory,
  render: (args, context) => (
    <DiffStory {...args} theme={context.globals.theme === 'dark' ? 'dark' : 'light'} />
  ),
  parameters: { layout: 'padded' },
} satisfies Meta<typeof DiffStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Token colors come from syntax-tokens.css classes, as in the file viewer. */
async function expectTokenColors(canvasElement: HTMLElement, theme: 'dark' | 'light') {
  await waitFor(() => expect(canvasElement.querySelector('.token.keyword')).not.toBeNull());
  const keyword = canvasElement.querySelector('.token.keyword')!;
  await expect(keyword.closest('pre')).toHaveAttribute('data-syntax-theme', theme);
  await expect(getComputedStyle(keyword).color).toBe(
    theme === 'dark' ? 'rgb(198, 120, 221)' : 'rgb(166, 38, 164)'
  );
  await expect(getComputedStyle(canvasElement.querySelector('.token.string')!).color).toBe(
    theme === 'dark' ? 'rgb(152, 195, 121)' : 'rgb(80, 161, 79)'
  );
  await expect(canvasElement.querySelector('.token[style]')).toBeNull();
}

export const SmallDiff: Story = {
  args: {
    lines: parseDetailedDiff(
      '@@ -1,3 +1,3 @@\n export function greet() {\n-  return "Hello";\n+  return "Welcome";\n }'
    ),
  },
  play: ({ canvasElement, globals }) =>
    expectTokenColors(canvasElement, globals.theme === 'dark' ? 'dark' : 'light'),
};

export const SmallDiffDark: Story = {
  ...SmallDiff,
  globals: { theme: 'dark' },
  play: ({ canvasElement }) => expectTokenColors(canvasElement, 'dark'),
};

export const LargeDiff: Story = {
  args: {
    lines: parseDetailedDiff(
      `@@ -0,0 +1,10000 @@\n${Array.from({ length: 10_000 }, (_, i) => `+export const value${i} = { label: "Row ${i}", enabled: true };`).join('\n')}`
    ),
  },
};

export const WrappedLines: Story = {
  args: {
    lines: parseDetailedDiff(
      `@@ -0,0 +1,1000 @@\n${Array.from({ length: 1000 }, (_, i) => `+const value${i} = "${'A long line that wraps across the viewport. '.repeat((i % 5) + 1)}";`).join('\n')}`
    ),
  },
};

export const LegacyWrappedPosition: Story = {
  args: {
    ...WrappedLines.args,
    initialScrollState: { top: 24_007, left: 0 },
  },
};

export const RestoredWrappedPosition: Story = {
  args: {
    ...WrappedLines.args,
    initialScrollState: { top: 32_007, left: 0, diffAnchor: { index: 500, offset: 7 } },
  },
};

export const HeaderLikeContent: Story = {
  args: {
    lines: parseDetailedDiff(
      '@@ -1,3 +1,3 @@\n before\n--- deleted SQL comment\n+++counter;\n after'
    ),
  },
};
