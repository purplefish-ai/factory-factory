import type { Meta, StoryObj } from '@storybook/react';
import { useQueryClient } from '@tanstack/react-query';
import { TRPCError } from '@trpc/server';
import type { CSSProperties } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { ThemeProvider } from '@/client/components/theme-provider';
import { STORY_TRPC_PENDING } from '@/client/testing/storybook-trpc';
import { FileCode } from './file-code';
import { FileViewer } from './file-viewer';
import { WorkspacePanelProvider } from './workspace-panel-context';

const fontStyle: CSSProperties & { '--font-mono': string } = {
  '--font-mono': '"Atkinson Hyperlegible Mono", monospace',
};

function readFileResult(size: number) {
  return {
    content: 'export const greeting = "Hello, world!";\nconsole.log(greeting);',
    language: 'typescript',
    size,
    isBinary: false,
    truncated: size > 1024 ** 2,
  };
}

const meta = {
  title: 'Workspace/FileViewer',
  component: FileViewer,
  parameters: {
    layout: 'padded',
    trpc: { handlers: { 'workspace.readFile': () => readFileResult(73) } },
  },
  decorators: [
    (Story) => (
      <WorkspacePanelProvider workspaceId="file-viewer-story">
        <div className="h-80 w-full bg-background text-foreground" style={fontStyle}>
          <Story />
        </div>
      </WorkspacePanelProvider>
    ),
  ],
  args: {
    workspaceId: 'file-viewer-story',
    filePath: 'example.ts',
    tabId: 'file-example',
  },
  tags: ['autodocs'],
} satisfies Meta<typeof FileViewer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AccessibleMonospaceFont: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findAllByText('greeting');
    const code = canvasElement.querySelector('code');
    await expect(code).not.toBeNull();
    await expect(code && getComputedStyle(code).fontFamily).toContain('Atkinson Hyperlegible Mono');
  },
};

export const DarkMonospaceFont: Story = {
  decorators: [
    (Story) => (
      <ThemeProvider forcedTheme="dark">
        <Story />
      </ThemeProvider>
    ),
  ],
  play: AccessibleMonospaceFont.play,
};

export const LargeSourceFile: Story = {
  render: () => (
    <div className="h-80 overflow-auto">
      <FileCode
        content={'/* multiline comment\ncontinues here */\nexport const greeting = "Hello";\n'.repeat(
          4000
        )}
        language="typescript"
        theme="dark"
      />
    </div>
  ),
};

export const MinifiedSourceFile: Story = {
  render: () => (
    <div className="h-80 overflow-auto">
      <FileCode content={`[${'{"x":1},'.repeat(124_998)}{"x":1}]`} language="json" theme="dark" />
    </div>
  ),
};

export const GigabyteFile: Story = {
  parameters: {
    trpc: { handlers: { 'workspace.readFile': () => readFileResult(1024 ** 3) } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('1.0 GB')).toBeVisible();
    await expect(
      canvas.getByText(
        'File truncated to 1MB. Actual size: 1.0 GB. Download it to get the whole file.'
      )
    ).toBeVisible();
  },
};

export const LoadingFile: Story = {
  parameters: { trpc: { handlers: { 'workspace.readFile': () => STORY_TRPC_PENDING } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Loading file…')).toBeVisible();
  },
};

export const LoadError: Story = {
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => {
          throw new Error('ENOENT: no such file or directory');
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Couldn't load file")).toBeVisible();
    await expect(canvas.getByText(/ENOENT: no such file or directory/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};

export const MissingTemporaryFile: Story = {
  args: { filePath: '/tmp/build.log' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'File no longer exists' });
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('File no longer exists')).toBeVisible();
  },
};

const refreshFixture = { failing: false };

function FailNextRefresh() {
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      onClick={() => {
        refreshFixture.failing = true;
        void queryClient.refetchQueries();
      }}
    >
      Fail next refresh
    </button>
  );
}

/** A failed refresh keeps the file under a notice, inside the panel's height. */
export const RefreshError: Story = {
  beforeEach: () => {
    refreshFixture.failing = false;
  },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => {
          if (refreshFixture.failing) {
            throw new Error('Worktree is busy');
          }
          return readFileResult(73);
        },
      },
    },
  },
  decorators: [
    (Story) => (
      <>
        <FailNextRefresh />
        <Story />
      </>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText('example.ts');
    await userEvent.click(canvas.getByRole('button', { name: 'Fail next refresh' }));
    const notice = await canvas.findByRole('status');
    await expect(notice).toHaveTextContent('Worktree is busy');
    await expect(canvas.getByText('example.ts')).toBeVisible();
    // The loaded file shares the panel with the notice instead of overflowing it.
    const panel = notice.closest('.h-80');
    const viewer = notice.parentElement;
    if (!(panel && viewer)) {
      throw new Error('Missing file viewer panel');
    }
    await expect(viewer.scrollHeight).toBeLessThanOrEqual(panel.clientHeight);
  },
};

export const MarkdownPreview: Story = {
  args: { filePath: 'README.md' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => ({
          content: '# Factory Factory\n\nPreviewed **Markdown**.',
          language: 'markdown',
          size: 42,
          isBinary: false,
          truncated: false,
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Factory Factory' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Code' })).toBeVisible();
  },
};

const imageResult = {
  content: '',
  language: 'image',
  size: 68,
  isBinary: true,
  truncated: false,
  image: {
    mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=',
  },
};

export const ImagePreview: Story = {
  args: { filePath: 'photo.png' },
  parameters: { trpc: { handlers: { 'workspace.readFile': () => imageResult } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const image = await canvas.findByRole('img', { name: 'photo.png' });
    await expect(image).toBeVisible();
    await waitFor(() => expect((image as HTMLImageElement).naturalWidth).toBeGreaterThan(0));
    await expect(canvas.queryByText("Can't preview this file")).toBeNull();
  },
};

export const BinaryFile: Story = {
  args: { filePath: 'dist/factory-factory.zip' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => ({
          content: '[Binary file - cannot display]',
          language: 'text',
          size: 4_718_592,
          isBinary: true,
          truncated: false,
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Can't preview this file")).toBeVisible();
    await expect(
      canvas.getByText("It's a binary file (4.5 MB). Download it to open it in another app.")
    ).toBeVisible();
    const downloads = canvas.getAllByRole('link', { name: 'Download' });
    await expect(downloads).toHaveLength(2);
    for (const link of downloads) {
      await expect(link).toHaveAttribute('download', 'factory-factory.zip');
    }
  },
};

export const InvalidImage: Story = {
  args: { filePath: 'broken.png' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => ({
          ...imageResult,
          image: { mimeType: 'image/png', data: 'aW52YWxpZA==' },
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(/Couldn't display image/)).toBeVisible();
  },
};

export const OversizedImage: Story = {
  args: { filePath: 'large.png' },
  parameters: {
    trpc: {
      handlers: {
        'workspace.readFile': () => {
          throw new Error('Image is too large to preview (maximum 20 MB)');
        },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Image is too large to preview/)).toBeVisible();
    const download = canvas.getByRole('link', { name: 'Download' });
    await expect(download).toBeVisible();
    await expect(download).toHaveAttribute('download', 'large.png');
  },
};
