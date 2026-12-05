import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import { ThemeProvider } from '@/client/components/theme-provider';
import { DiffViewer } from './diff-viewer';
import { WorkspacePanelProvider } from './workspace-panel-context';

const sourceDiff = [
  'diff --git a/src/greeting.ts b/src/greeting.ts',
  'index 3b18e51..b1e6722 100644',
  '--- a/src/greeting.ts',
  '+++ b/src/greeting.ts',
  '@@ -1,3 +1,4 @@',
  '-export const greeting = "Hello";',
  '+export const greeting = "Hello, world!";',
  '+export const farewell = "Goodbye";',
  ' console.log(greeting);',
  ' ',
].join('\n');

const markdownDiff = [
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,2 +1,3 @@',
  ' # Project',
  '+',
  '+Run `pnpm dev` to start.',
].join('\n');

const meta = {
  title: 'Workspace/DiffViewer',
  component: DiffViewer,
  parameters: {
    layout: 'padded',
    trpc: { handlers: { 'workspace.getFileDiff': () => ({ diff: sourceDiff }) } },
  },
  decorators: [
    (Story) => (
      <WorkspacePanelProvider workspaceId="diff-viewer-story">
        <div className="h-80 w-full bg-background text-foreground">
          <Story />
        </div>
      </WorkspacePanelProvider>
    ),
  ],
  args: {
    workspaceId: 'diff-viewer-story',
    filePath: 'src/greeting.ts',
    tabId: 'diff-greeting',
  },
} satisfies Meta<typeof DiffViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A source diff: the header shows the path with no actions. */
export const SourceDiff: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('src/greeting.ts')).toBeVisible();
  },
};

// DiffViewer picks its syntax theme from the ThemeProvider, so force it as well as the CSS theme.
export const SourceDiffDark: Story = {
  ...SourceDiff,
  globals: { theme: 'dark' },
  decorators: [
    (Story) => (
      <ThemeProvider forcedTheme="dark">
        <Story />
      </ThemeProvider>
    ),
  ],
};

/** A Markdown diff opens on its preview, with a toggle back to the diff. */
export const MarkdownDiff: Story = {
  args: { filePath: 'README.md', tabId: 'diff-readme' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.getFileDiff': () => ({ diff: markdownDiff }),
        'workspace.readFile': () => ({
          content: '# Project\n\nRun `pnpm dev` to start.',
          language: 'markdown',
          size: 38,
          isBinary: false,
          truncated: false,
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Diff' })).toBeVisible();
  },
};

/** A long path truncates instead of pushing the actions out of the header. */
export const LongPathPhone: Story = {
  ...MarkdownDiff,
  args: {
    filePath: 'packages/documentation/guides/getting-started/installation/README.md',
    tabId: 'diff-long',
  },
  globals: { viewport: { value: 'phone', isRotated: false } },
};
