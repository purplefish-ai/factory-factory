import type { Meta, StoryObj } from '@storybook/react';
import { OutputBlock } from './output-block';

const LONG_OUTPUT = Array.from(
  { length: 24 },
  (_, index) =>
    `line ${index + 1}: src/client/features/chat/agent-activity/tool-renderers/tool-input-renderer.tsx passed`
).join('\n');

const meta = {
  title: 'Shared/OutputBlock',
  component: OutputBlock,
  parameters: { layout: 'padded' },
  args: { children: LONG_OUTPUT },
  decorators: [
    (Story) => (
      <div className="max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof OutputBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Tool output: muted surface, long lines scroll sideways, capped at the medium height. */
export const ToolOutput: Story = {
  args: { maxHeight: 'md' },
};

export const ToolError: Story = {
  args: {
    maxHeight: 'md',
    tone: 'danger',
    children: 'Error: ENOENT: no such file or directory, open "src/missing.ts"',
  },
};

/** A command wraps instead of scrolling sideways. */
export const WrappedCommand: Story = {
  args: {
    wrap: true,
    children:
      'pnpm exec vitest run src/client/features/chat/agent-activity/tool-renderers --reporter=verbose --coverage',
  },
};

/** The four height caps side by side; `none` grows with its content. */
export const Heights: Story = {
  render: () => (
    <div className="grid gap-3">
      {(['xs', 'sm', 'md', 'lg'] as const).map((maxHeight) => (
        <div key={maxHeight} className="space-y-1">
          <div className="text-2xs text-muted-foreground">maxHeight=&quot;{maxHeight}&quot;</div>
          <OutputBlock maxHeight={maxHeight}>{LONG_OUTPUT}</OutputBlock>
        </div>
      ))}
    </div>
  ),
};

/** `subtle` and `none` surfaces: raw details, and a block inside a caller-drawn box. */
export const Surfaces: Story = {
  render: () => (
    <div className="grid gap-3">
      <OutputBlock tone="subtle" maxHeight="lg" wrap>
        {JSON.stringify({ tool: 'AskUserQuestion', result: 'Group by workspace' }, null, 2)}
      </OutputBlock>
      <div className="rounded-md bg-success/10 px-1.5 py-1">
        <div className="mb-0.5 text-2xs font-medium text-success">Add</div>
        <OutputBlock tone="none" maxHeight="xs">
          {LONG_OUTPUT}
        </OutputBlock>
      </div>
    </div>
  ),
};

export const ToolOutputDark: Story = {
  args: { maxHeight: 'md' },
  globals: { theme: 'dark' },
};
