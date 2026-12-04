import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Button } from '@/components/ui/button';
import { FollowLog } from './follow-log';

function devServerLog(lineCount: number): string {
  const lines = ['Connected!', '', '> vite --port 5173', ''];
  for (let index = 0; lines.length < lineCount; index++) {
    lines.push(`[vite] hmr update /src/client/routes/page-${index}.tsx`);
  }
  return `${lines.join('\n')}\n`;
}

const longLine =
  'warning: The `punycode` module is deprecated. Please use a userland alternative instead. ' +
  'at node:internal/modules/cjs/loader:1234:14 (Use `node --trace-deprecation ...` to show where the warning was created)';

const meta = {
  title: 'Workspace/FollowLog',
  component: FollowLog,
  args: {
    output: devServerLog(40),
    emptyMessage: 'Waiting for dev server output…',
    className: 'h-64 w-[560px] rounded-md border',
  },
} satisfies Meta<typeof FollowLog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Output: Story = {};

export const OutputDark: Story = { globals: { theme: 'dark' } };

export const WaitingForOutput: Story = { args: { output: '' } };

export const LongLinesWrap: Story = {
  args: { output: `${devServerLog(6)}${longLine}\n${longLine}\n`, className: 'h-64 w-80 border' },
};

/** The log in a small callout, as in the failed-setup banner. */
export const Compact: Story = {
  args: {
    output:
      '$ pnpm install\nERR_PNPM_FETCH_404 GET https://registry.npmjs.org/missing: Not Found\n',
    className: 'h-32 w-[560px] rounded-md border p-2',
  },
};

function StreamingLog() {
  const [lineCount, setLineCount] = useState(30);
  return (
    <div className="flex w-[560px] flex-col gap-2">
      <Button size="sm" className="self-start" onClick={() => setLineCount((count) => count + 20)}>
        Append output
      </Button>
      <FollowLog
        output={devServerLog(lineCount)}
        emptyMessage="Waiting for dev server output…"
        className="h-64 rounded-md border"
      />
    </div>
  );
}

const atEnd = (log: HTMLElement) => log.scrollHeight - log.clientHeight - log.scrollTop <= 8;

/** New output follows the end; a reader who scrolls up stays put until back at the end. */
export const FollowsUntilScrolledUp: Story = {
  render: () => <StreamingLog />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const append = canvas.getByRole('button', { name: 'Append output' });
    const log = canvas.getByText(/vite --port 5173/).parentElement;
    if (!log) {
      throw new Error('Expected the log viewport');
    }

    await waitFor(() => expect(atEnd(log)).toBe(true));
    await userEvent.click(append);
    await waitFor(() => expect(atEnd(log)).toBe(true));

    log.scrollTop = 0;
    await waitFor(() => expect(log.scrollTop).toBe(0));
    await userEvent.click(append);
    // Give a follow scroll time to start; it must not.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(log.scrollTop).toBe(0);

    log.scrollTop = log.scrollHeight;
    await waitFor(() => expect(atEnd(log)).toBe(true));
    await userEvent.click(append);
    await waitFor(() => expect(atEnd(log)).toBe(true));
  },
};
