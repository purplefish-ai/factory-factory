import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { IconButton } from './icon-button';
import { PanelHeader } from './panel-header';
import { StatusDot } from './status-indicators';

const meta = {
  title: 'Shared/PanelHeader',
  component: PanelHeader,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="w-[380px] border bg-background">
        <Story />
        <div className="h-16 p-3 text-xs text-muted-foreground">Panel content</div>
      </div>
    ),
  ],
} satisfies Meta<typeof PanelHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A search field and a trailing action above a file tree. */
export const Toolbar: Story = {
  args: {
    variant: 'toolbar',
    actions: (
      <IconButton label="Refresh file tree" size="icon-xs">
        <ArrowsClockwiseIcon />
      </IconButton>
    ),
    children: (
      <div className="relative">
        <MagnifyingGlassIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label="Search files"
          placeholder="Search files…"
          className="pl-8 md:h-7 md:text-xs"
        />
      </div>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Search files' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Refresh file tree' })).toBeVisible();
  },
};

/** A status line above a log, led by a status dot. */
export const ToolbarStatus: Story = {
  args: {
    variant: 'toolbar',
    icon: <StatusDot tone="working" size="xs" />,
    description: 'Startup script: Running…',
  },
};

/** The panel's subject with a count and an action, as in Child workspaces. */
export const Summary: Story = {
  args: {
    icon: <TreeStructureIcon />,
    title: 'Child workspaces',
    meta: (
      <Badge variant="secondary" size="count">
        3
      </Badge>
    ),
    actions: (
      <IconButton label="New child workspace" size="icon-xs">
        <PlusIcon />
      </IconButton>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { level: 2, name: 'Child workspaces' })).toBeVisible();
  },
};

/** A title with a description and details under it, as in an automation's Runs tab. */
export const SummaryWithDetails: Story = {
  args: {
    icon: <RobotIcon />,
    title: 'Review the open pull requests every morning before standup',
    meta: <Badge variant="secondary">Active</Badge>,
    description: 'Daily at 09:00 (America/New_York)',
    children: (
      <>
        <p className="text-xs text-muted-foreground">
          Review the open pull requests and summarize anything that needs attention.
        </p>
        <Button variant="link" size="compact" className="h-auto p-0 text-xs">
          Manage automation
        </Button>
      </>
    ),
  },
};

export const SummaryWithDetailsDark: Story = { ...SummaryWithDetails, globals: { theme: 'dark' } };

/** A muted notice with an action and no title, as in the inbox. */
export const SummaryNotice: Story = {
  args: {
    className: 'text-xs',
    children: (
      <>
        <p>Delivery could not be confirmed. Retrying may notify the agent again.</p>
        <Button variant="outline" size="sm">
          Retry mail notification
        </Button>
      </>
    ),
  },
};

/** A file path with its preview toggle and file facts. */
export const File: Story = {
  args: {
    variant: 'file',
    icon: <FileCodeIcon />,
    title: 'docs/guides/getting-started/installation.md',
    actions: (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Button variant="ghost" size="compact">
          <EyeIcon />
          Preview
        </Button>
        <span>4.2 KB</span>
        <span className="uppercase">markdown</span>
      </div>
    ),
  },
};

/** A long path truncates on one line and leaves the actions in place. */
export const FilePhone: Story = {
  ...File,
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvas.getByRole('heading', { name: /installation\.md/ });
    await expect(heading.scrollWidth).toBeGreaterThan(heading.clientWidth);
    await expect(canvas.getByRole('button', { name: 'Preview' })).toBeVisible();
  },
};
