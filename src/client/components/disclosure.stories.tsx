import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { Disclosure } from './disclosure';
import { OutputBlock } from './output-block';

const RAW = JSON.stringify(
  { tool: 'Bash', input: { command: 'pnpm test', timeout: 120_000 }, status: 'completed' },
  null,
  2
);

const meta = {
  title: 'Shared/Disclosure',
  component: Disclosure,
  parameters: { layout: 'padded' },
  args: {
    summary: 'Raw payload',
    className: 'max-w-md text-xs',
    children: <OutputBlock maxHeight="md">{RAW}</OutputBlock>,
  },
} satisfies Meta<typeof Disclosure>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Collapsed by default; the summary button opens it and the chevron turns down. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole('button', { name: 'Raw payload' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas.queryByText(/"tool": "Bash"/)).not.toBeVisible();
    await userEvent.click(trigger);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(canvas.getByText(/"tool": "Bash"/)).toBeVisible();
  },
};

export const DefaultOpen: Story = {
  args: { defaultOpen: true },
};

/** Keyboard focus shows the shared focus ring on the summary button. */
export const Focused: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    const trigger = within(canvasElement).getByRole('button', { name: 'Raw payload' });
    await expect(trigger).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  },
};

/** Transcript rows put the chevron after an icon and label, like tool calls. */
export const TranscriptRow: Story = {
  args: {
    chevron: 'end',
    triggerClassName: 'gap-2',
    contentClassName: 'mt-2',
    summary: (
      <span className="flex min-w-0 items-center gap-2 text-xs">
        <GitPullRequestIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">PR update · delivered</span>
      </span>
    ),
    children: (
      <p className="pl-5.5 text-sm whitespace-pre-wrap">
        CI failed on lint: 2 errors in src/app.ts.
      </p>
    ),
  },
};

/** Muted support details under a heading, as on the automation pages. */
export const MutedDetails: Story = {
  args: {
    summary: 'Details',
    className: 'max-w-md text-xs text-muted-foreground',
    contentClassName: 'mt-2',
    defaultOpen: true,
    children: (
      <p>Event-triggered automation agent-1 · Definition enabled · Management revision 4</p>
    ),
  },
};

function ControlledDisclosure() {
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-sm rounded-md border">
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        triggerClassName="w-full gap-1.5 rounded-none px-3 py-2 text-xs font-medium focus-visible:ring-inset hover:bg-muted/50"
        contentClassName="mt-0"
        summary={<span>Completed · 2</span>}
      >
        <ul className="divide-y border-t text-sm">
          <li className="px-3 py-2">Security review</li>
          <li className="px-3 py-2">Finished audit</li>
        </ul>
      </Disclosure>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
        {open ? 'Expanded' : 'Collapsed'}
      </p>
    </div>
  );
}

/** A full-width row whose open state the caller keeps, as in the sub-agent list. */
export const Controlled: Story = {
  render: () => <ControlledDisclosure />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Completed · 2' }));
    await expect(canvas.getByText('Expanded')).toBeVisible();
    await expect(canvas.getByText('Finished audit')).toBeVisible();
  },
};
