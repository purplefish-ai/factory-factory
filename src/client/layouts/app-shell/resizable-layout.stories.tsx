import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, waitFor, within } from 'storybook/test';
import { DataImportResultsProvider } from '@/client/features/data-import/data-import-results';
import NewProjectPage from '@/client/routes/projects/new';
import { AppLayout, HeaderBoundary } from './resizable-layout';

const meta = {
  title: 'Navigation/FirstRun',
  component: AppLayout,
  parameters: {
    layout: 'fullscreen',
    trpc: {
      handlers: {
        'project.list': () => [],
        'project.checkGithubAuth': () => ({ isAuthenticated: true, username: 'developer' }),
        'admin.checkCLIHealth': () => null,
      },
    },
  },
  decorators: [
    (Story) => (
      <DataImportResultsProvider>
        <Story />
      </DataImportResultsProvider>
    ),
  ],
  args: { children: <NewProjectPage />, className: 'h-dvh' },
} satisfies Meta<typeof AppLayout>;
export default meta;
type Story = StoryObj<typeof meta>;
export const BrowserOnboarding: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Get started')).toBeVisible();
    await expect(canvas.getByRole('tab', { name: 'GitHub URL' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(canvas.queryByRole('button', { name: 'Toggle sidebar' })).not.toBeInTheDocument();
    await expect(canvasElement.querySelector('[data-slot="sidebar"]')).toBeNull();
  },
};
export const PhoneOnboarding: Story = {
  ...BrowserOnboarding,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

/** The nearest ancestor that scrolls its overflowing content, if any. */
function scrollingAncestor(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

/**
 * Onboarding taller than a short window, with every CLI needing attention: the
 * page opens at its top with the URL field focused, and scrolls inside the
 * shell, so its last control can be reached. The shell clips overflow, so
 * content with no scroller of its own would be cut off.
 */
export const ShortWindowOnboarding: Story = {
  args: { className: 'h-[420px]' },
  parameters: {
    trpc: {
      handlers: {
        'project.list': () => [],
        'project.checkGithubAuth': () => ({ isAuthenticated: false }),
        'admin.checkCLIHealth': () => ({
          claude: { isInstalled: true, isAuthenticated: false },
          codex: { isInstalled: true, isAuthenticated: false },
          github: { isInstalled: false, isAuthenticated: false },
          allHealthy: false,
        }),
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const importButton = await canvas.findByRole('button', { name: 'Import from Backup' });
    const main = canvasElement.querySelector('main');
    const scroller = scrollingAncestor(importButton);
    if (!(main && scroller && main.contains(scroller))) {
      throw new Error('The onboarding page has no scroller inside the shell');
    }
    // The URL field takes focus without scrolling, so the page opens at the logo.
    await waitFor(() => expect(canvas.getByLabelText('GitHub Repository URL')).toHaveFocus());
    await expect(scroller.scrollTop).toBe(0);
    const shell = main.getBoundingClientRect();
    await expect(
      canvas.getByText('Get started').getBoundingClientRect().top
    ).toBeGreaterThanOrEqual(shell.top);
    scroller.scrollTo({ top: scroller.scrollHeight });
    const button = importButton.getBoundingClientRect();
    await expect(button.top).toBeGreaterThanOrEqual(shell.top);
    await expect(button.bottom).toBeLessThanOrEqual(shell.bottom);
  },
};
export const ShortPhoneOnboarding: Story = {
  ...ShortWindowOnboarding,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

const reportHeaderError = fn();

function CrashingHeader(): never {
  throw new TypeError("Cannot read properties of undefined (reading 'title')");
}

/** A header render error leaves a compact fallback in the header's place; the page keeps working. */
export const HeaderRenderError: Story = {
  render: () => (
    <div className="flex h-dvh flex-col bg-background">
      <HeaderBoundary>
        <CrashingHeader />
      </HeaderBoundary>
      <main className="flex-1 p-4 text-sm">Page content</main>
    </div>
  ),
  beforeEach: () => {
    // The boundary reports caught errors through `reportError`, which the test
    // runner would treat as an uncaught page error.
    const original = globalThis.reportError;
    globalThis.reportError = reportHeaderError;
    reportHeaderError.mockReset();
    return () => {
      globalThis.reportError = original;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent("Couldn't show the header");
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(canvas.getByText('Page content')).toBeVisible();
    await expect(reportHeaderError).toHaveBeenCalled();
  },
};
export const HeaderRenderErrorDark: Story = {
  ...HeaderRenderError,
  globals: { theme: 'dark' },
};
