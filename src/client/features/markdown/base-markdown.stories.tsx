import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fn } from 'storybook/test';
import { resolveWorkspaceFileLink } from '@/client/lib/workspace-file-links';
import { Button } from '@/components/ui/button';
import { BaseMarkdownRenderer } from './base-markdown';

const meta = {
  title: 'Shared/Markdown',
  component: BaseMarkdownRenderer,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof BaseMarkdownRenderer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PlainMarkdown: Story = {
  args: { content: '# Workspace notes\n\nPlain **Markdown** loads without the diagram engine.' },
};

const STREAMING_REPLY = [
  '## Streaming reply',
  '',
  'Completed blocks stay parsed while the **last** block grows.',
  '',
  '```ts',
  'const first = 1;',
  '',
  'const second = 2;',
  '```',
  '',
  '- tight item',
  '- loose item',
  '',
  '  continued',
  '',
  '| Column | Value |',
  '| ------ | ----: |',
  '| a      |     1 |',
  '',
  'The final paragraph is still arriving',
].join('\n');

function StreamingMarkdownDemo() {
  const [length, setLength] = useState(STREAMING_REPLY.indexOf('| Column'));
  const streaming = length < STREAMING_REPLY.length;
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setLength(0)}>
          Restart
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setLength((current) => Math.min(STREAMING_REPLY.length, current + 40))}
        >
          Stream 40 characters
        </Button>
      </div>
      <BaseMarkdownRenderer content={STREAMING_REPLY.slice(0, length)} streaming={streaming} />
    </div>
  );
}

/** Streaming repairs incomplete Markdown and fades in new words; the finished text renders exactly. */
export const Streaming: Story = {
  args: { content: STREAMING_REPLY },
  render: () => <StreamingMarkdownDemo />,
};

export const WindowsFileLinks: Story = {
  args: {
    content: [
      'Workspace files on Windows open in the editor:',
      '',
      String.raw`- [foo.ts:12](C:\repo\src\foo.ts:12)`,
      '- [bar.ts](C:/repo/src/bar.ts)',
      '- [Outside the workspace](C:/elsewhere/baz.ts) stays inert',
      '- [Unsafe](javascript:alert(1)) is blanked',
    ].join('\n'),
    resolveWorkspaceFileLink: (href: string) => resolveWorkspaceFileLink(href, String.raw`C:\repo`),
    onWorkspaceFileLink: fn(),
  },
};

export const Mermaid: Story = {
  args: { content: '```mermaid\ngraph LR\n  Workspace --> Session\n  Session --> Result\n```' },
};

export const MermaidClass: Story = {
  args: {
    content: '```mermaid\nclassDiagram\n  Workspace "1" --> "*" Session\n  Session --> Result\n```',
  },
};

export const MermaidState: Story = {
  args: {
    content:
      '```mermaid\nstateDiagram-v2\n  [*] --> Ready\n  Ready --> Running\n  Running --> Complete\n  Complete --> [*]\n```',
  },
};

export const InvalidMermaid: Story = {
  args: { content: '```mermaid\nthis is not a diagram\n```' },
};

export const MermaidRecovery: Story = {
  args: { content: '' },
  render: function Recovery() {
    const [complete, setComplete] = useState(false);
    return (
      <>
        <Button onClick={() => setComplete((value) => !value)}>
          {complete ? 'Show incomplete diagram' : 'Complete diagram'}
        </Button>
        <BaseMarkdownRenderer
          content={
            complete
              ? '```mermaid\ngraph LR\n  Workspace --> Session\n```'
              : '```mermaid\ngraph LR\n  Workspace -->\n```'
          }
        />
      </>
    );
  },
};

/** Width of each character in an element's text, measured as rendered. */
function characterWidths(element: Element): number[] {
  const text = element.firstChild;
  if (!(text instanceof Text)) {
    throw new Error('Expected a single text node');
  }
  // Ranges take UTF-16 offsets, so step through code units.
  return Array.from({ length: text.length }, (_, index) => {
    const range = document.createRange();
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    return range.getBoundingClientRect().width;
  });
}

/** Code shows every character in its own cell: no ligature hides the space before `--`. */
export const InlineCodeWithoutLigatures: Story = {
  args: {
    content: '`biome rage --linter` and `a -> b => c != d === e` keep every space.',
  },
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    const codes = canvasElement.querySelectorAll('code');
    await expect(codes).toHaveLength(2);
    for (const code of codes) {
      await expect(getComputedStyle(code).fontFamily).toContain('Geist Mono');
      // A ligature collapses two characters into one cell (3.6px each at 12px);
      // subpixel layout alone varies widths by hundredths of a pixel.
      const widths = characterWidths(code);
      const cell = widths[0] ?? 0;
      await expect(cell).toBeGreaterThan(0);
      await expect(widths.filter((width) => Math.abs(width - cell) > 0.5)).toEqual([]);
    }
  },
};
