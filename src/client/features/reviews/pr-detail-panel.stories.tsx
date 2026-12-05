import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { PRWithFullDetails } from '@/shared/github-types';
import { type PRDetailPanelProps, type PRDetailTab, PRDetailPanel } from './pr-detail-panel';

/** Holds the tab like the dashboard does, so tab clicks and i/d work in every story. */
function StatefulPRDetailPanel(props: PRDetailPanelProps) {
  const [activeTab, setActiveTab] = useState(props.activeTab);
  return (
    <PRDetailPanel
      {...props}
      activeTab={activeTab}
      onTabChange={(tab) => {
        props.onTabChange(tab);
        setActiveTab(tab);
      }}
    />
  );
}

const meta = {
  title: 'Reviews/PRDetailPanel',
  component: PRDetailPanel,
  // Keyed by the arg so changing the Controls' tab starts from that tab.
  render: (args) => <StatefulPRDetailPanel key={args.activeTab} {...args} />,
  args: {
    activeTab: 'info',
    onTabChange: fn(),
    onRetryDiff: fn(),
  },
  parameters: {
    layout: 'fullscreen',
  },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="h-[600px] border rounded-md overflow-hidden">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PRDetailPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

const mockPR: PRWithFullDetails = {
  number: 123,
  title: 'Add new feature for user authentication',
  url: 'https://github.com/example/repo/pull/123',
  author: { login: 'johndoe' },
  repository: { name: 'repo', nameWithOwner: 'example/repo' },
  createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
  updatedAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
  isDraft: false,
  state: 'OPEN',
  reviewDecision: 'REVIEW_REQUIRED',
  statusCheckRollup: [
    {
      __typename: 'CheckRun',
      name: 'Build',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      detailsUrl: 'https://github.com/example/repo/actions/runs/1',
    },
    {
      __typename: 'CheckRun',
      name: 'Test',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      detailsUrl: 'https://github.com/example/repo/actions/runs/2',
    },
    {
      __typename: 'CheckRun',
      name: 'Lint',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
    },
  ],
  reviews: [
    {
      id: '1',
      author: { login: 'alice' },
      state: 'COMMENTED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
      body: 'Looks good overall',
    },
  ],
  comments: [
    {
      id: '1',
      author: { login: 'alice' },
      body: 'Great work! Just a few minor suggestions:\n\n1. Consider adding more tests\n2. The variable naming could be improved\n\n```js\nconst user = getUser();\n```',
      createdAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
      updatedAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
      url: 'https://github.com/example/repo/pull/123#issuecomment-1',
    },
    {
      id: '2',
      author: { login: 'johndoe' },
      body: "Thanks for the feedback! I'll address those in the next commit.",
      createdAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
      updatedAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
      url: 'https://github.com/example/repo/pull/123#issuecomment-2',
    },
  ],
  labels: [
    { name: 'feature', color: '0e8a16' },
    { name: 'needs-review', color: 'fbca04' },
  ],
  additions: 150,
  deletions: 25,
  changedFiles: 8,
  headRefName: 'feature/auth',
  baseRefName: 'main',
  mergeStateStatus: 'CLEAN',
};

const mockApprovedPR: PRWithFullDetails = {
  ...mockPR,
  reviewDecision: 'APPROVED',
  reviews: [
    {
      id: '1',
      author: { login: 'alice' },
      state: 'APPROVED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
    },
    {
      id: '2',
      author: { login: 'bob' },
      state: 'APPROVED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 15).toISOString(),
    },
  ],
};

const mockChangesRequestedPR: PRWithFullDetails = {
  ...mockPR,
  reviewDecision: 'CHANGES_REQUESTED',
  mergeStateStatus: 'BLOCKED',
  reviews: [
    {
      id: '1',
      author: { login: 'alice' },
      state: 'CHANGES_REQUESTED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
      body: 'Please fix the security issue',
    },
  ],
};

const mockDiff = `diff --git a/src/lib/login.ts b/src/lib/login.ts
new file mode 100644
index 0000000..1234567
--- /dev/null
+++ b/src/lib/login.ts
@@ -0,0 +1,25 @@
+import { validateCredentials } from './validate';
+import { createSession } from './session';
+
+export interface LoginParams {
+  email: string;
+  password: string;
+}
+
+export async function login(params: LoginParams) {
+  const { email, password } = params;
+
+  // Validate credentials
+  const user = await validateCredentials(email, password);
+  if (!user) {
+    throw new Error('Invalid credentials');
+  }
+
+  // Create session
+  const session = await createSession(user.id);
+
+  return {
+    user,
+    session,
+  };
+}
diff --git a/web/my b/logout.ts b/web/my b/logout.ts
index abcdef0..9876543
--- a/web/my b/logout.ts
+++ b/web/my b/logout.ts
@@ -1,5 +1,12 @@
 import { destroySession } from './session';

-export async function logout(sessionId: string) {
+export interface LogoutOptions {
+  sessionId: string;
+  clearCookies?: boolean;
+}
+
+export async function logout(options: LogoutOptions) {
+  const { sessionId, clearCookies = true } = options;
   await destroySession(sessionId);
+  return { success: true, clearedCookies: clearCookies };
 }`;

export const Default: Story = {
  args: {
    pr: mockPR,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

export const NoPRSelected: Story = {
  args: {
    pr: null,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

export const NoPRSelectedDark: Story = {
  ...NoPRSelected,
  globals: { theme: 'dark' },
};

export const WithApprovedStatus: Story = {
  args: {
    pr: mockApprovedPR,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

export const WithChangesRequested: Story = {
  args: {
    pr: mockChangesRequestedPR,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

export const Approving: Story = {
  args: {
    pr: mockPR,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: true,
  },
};

export const WithDiff: Story = {
  args: {
    pr: mockPR,
    activeTab: 'diff',
    diff: mockDiff,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

export const DiffLoading: Story = {
  args: {
    pr: mockPR,
    activeTab: 'diff',
    diff: null,
    diffLoading: true,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
};

/** The diff loads when the Diff tab opens, as the dashboard's diff query does. */
export const Interactive: Story = {
  args: {
    pr: mockPR,
    diff: null,
    diffLoading: false,
    onOpenGitHub: () => undefined,
    onApprove: () => undefined,
    approving: false,
  },
  render: function InteractiveStory() {
    const [activeTab, setActiveTab] = useState<PRDetailTab>('info');
    const [diff, setDiff] = useState<string | null>(null);
    const [diffLoading, setDiffLoading] = useState(false);
    const [approving, setApproving] = useState(false);
    const [pr, setPR] = useState(mockPR);

    const handleTabChange = (tab: PRDetailTab) => {
      setActiveTab(tab);
      if (tab === 'diff' && !diff && !diffLoading) {
        setDiffLoading(true);
        setTimeout(() => {
          setDiff(mockDiff);
          setDiffLoading(false);
        }, 1000);
      }
    };

    const handleApprove = () => {
      setApproving(true);
      setTimeout(() => {
        setApproving(false);
        setPR((prev) => ({ ...prev, reviewDecision: 'APPROVED' as const }));
      }, 1500);
    };

    return (
      <PRDetailPanel
        pr={pr}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        diff={diff}
        diffLoading={diffLoading}
        onRetryDiff={() => undefined}
        onOpenGitHub={() => window.open(mockPR.url, '_blank')}
        onApprove={handleApprove}
        approving={approving}
      />
    );
  },
};

const mockMixedStatusPR: PRWithFullDetails = {
  ...mockPR,
  reviewDecision: 'CHANGES_REQUESTED',
  mergeStateStatus: 'DIRTY',
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'Build', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'CheckRun', name: 'E2E', status: 'IN_PROGRESS', conclusion: null },
    { __typename: 'CheckRun', name: 'Deploy preview', status: 'QUEUED', conclusion: null },
    { __typename: 'CheckRun', name: 'Test', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'Benchmarks', status: 'COMPLETED', conclusion: 'TIMED_OUT' },
    { __typename: 'CheckRun', name: 'Docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
  ],
  reviews: [
    {
      id: '1',
      author: { login: 'alice' },
      state: 'CHANGES_REQUESTED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
    },
    {
      id: '2',
      author: { login: 'bob' },
      state: 'APPROVED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 40).toISOString(),
    },
    {
      id: '3',
      author: { login: 'carol' },
      state: 'COMMENTED',
      submittedAt: new Date(Date.now() - 1000 * 60 * 20).toISOString(),
    },
  ],
};

/** Every check, review and merge state uses the shared status tones and readable labels. */
export const MixedStatuses: Story = {
  args: { ...Default.args, pr: mockMixedStatusPR },
};

export const MixedStatusesDark: Story = {
  ...MixedStatuses,
  globals: { theme: 'dark' },
};

export const WithApprovedStatusDark: Story = {
  ...WithApprovedStatus,
  globals: { theme: 'dark' },
};

export const WithDiffDark: Story = {
  ...WithDiff,
  globals: { theme: 'dark' },
};

export const KeyboardShortcuts: Story = {
  args: {
    pr: mockPR,
    diff: mockDiff,
    diffLoading: false,
    onOpenGitHub: fn(),
    onApprove: fn(),
    approving: false,
  },
  parameters: {
    docs: {
      description: {
        story:
          'Approving submits a GitHub review, so its shortcut is Shift+A. Tab shortcuts (i/d) ignore modified keys, so ⌘D still reaches the browser.',
      },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const approve = canvas.getByRole('button', { name: /^Approve/ });
    await expect(approve).toHaveAttribute('aria-keyshortcuts', 'Shift+A');
    await expect(approve).toHaveTextContent('⇧A');

    await userEvent.keyboard('{Meta>}d{/Meta}');
    await expect(canvas.getByRole('tab', { name: 'Info' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    await userEvent.keyboard('d');
    await waitFor(() =>
      expect(canvas.getByRole('tab', { name: 'Diff' })).toHaveAttribute('aria-selected', 'true')
    );
  },
};

const retryDiff = fn();
export const DiffError: Story = {
  args: { ...Default.args, diffError: 'GitHub is unavailable', onRetryDiff: retryDiff },
  beforeEach: () => {
    retryDiff.mockClear();
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('tab', { name: 'Diff' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('GitHub is unavailable');
    await expect(retryDiff).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(retryDiff).toHaveBeenCalledOnce();
  },
};
export const DiffErrorDark: Story = { ...DiffError, globals: { theme: 'dark' } };

/** A failed refresh keeps the loaded diff under a Retry strip. */
export const DiffRefreshError: Story = {
  args: { ...WithDiff.args, diffError: 'GitHub is unavailable', onRetryDiff: retryDiff },
  beforeEach: () => {
    retryDiff.mockClear();
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Couldn't refresh pull request diff/)).toBeVisible();
    await expect(canvas.getAllByTestId('diff-file-name').length).toBeGreaterThan(0);
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(retryDiff).toHaveBeenCalledOnce();
  },
};
export const DiffErrorPhone: Story = {
  ...DiffError,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

/** In a 320px panel the status chips drop under the counts and wrap instead of being clipped. */
export const NarrowPanel: Story = {
  args: Default.args,
  decorators: [
    (Story) => (
      <div className="w-[320px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const chip = await canvas.findByText('Ready to merge');
    const bar = chip.closest('[data-slot="panel-header"]');
    await expect(bar).not.toBeNull();
    const barRight = bar?.getBoundingClientRect().right ?? 0;
    await expect(chip.getBoundingClientRect().right).toBeLessThanOrEqual(barRight);
  },
};

const labelledPR = (colors: string[]): PRWithFullDetails => ({
  ...mockPR,
  labels: colors.map((color, index) => ({ name: `label ${index + 1} #${color}`, color })),
});

/** Dark GitHub label colors get lighter text in dark mode so they stay readable. */
export const DarkLabelsDark: Story = {
  args: { ...Default.args, pr: labelledPR(['000000', '1d2125', '5319e7', '0e1a6b', 'b60205']) },
  globals: { theme: 'dark' },
};

/** Pale GitHub label colors get darker text in light mode so they stay readable. */
export const PaleLabels: Story = {
  args: { ...Default.args, pr: labelledPR(['ffffff', 'fef2c0', 'c5def5', 'fbca04', 'bfdadc']) },
  globals: { theme: 'light' },
};

const BOT_COMMENT = [
  '## Review summary',
  '',
  'Found **2 issues** in [the login flow](https://example.com/docs/login).',
  '',
  '| File | Severity |',
  '| --- | --- |',
  '| `src/lib/login.ts` | High |',
  '| `src/lib/session.ts` | Low |',
  '',
  '<details>',
  '<summary>Prompt for agents</summary>',
  '',
  'Check `destroySession` before clearing cookies.',
  '',
  '</details>',
  '',
  '<script>window.prCommentInjected = true</script>',
].join('\n');

/**
 * Comment bodies use the shared Markdown renderer's compact variant, with
 * GitHub's HTML sanitized rather than shown as text.
 */
export const BotCommentMarkdown: Story = {
  args: {
    ...Default.args,
    pr: {
      ...mockPR,
      comments: [
        {
          id: 'bot',
          author: { login: 'review-bot' },
          body: BOT_COMMENT,
          createdAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
          updatedAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
          url: 'https://github.com/example/repo/pull/123#issuecomment-3',
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = await canvas.findByRole('heading', { name: 'Review summary' });
    await expect(getComputedStyle(heading).fontSize).toBe('14px');
    const cell = canvas.getByRole('cell', { name: 'High' });
    await expect(getComputedStyle(cell).borderTopWidth).toBe('1px');
    await expect(canvas.getByText('Prompt for agents').closest('details')).not.toBeNull();
    await expect(canvasElement.querySelector('script')).toBeNull();
    await expect(canvasElement.textContent).not.toContain('prCommentInjected');
    await expect(canvas.getByRole('link', { name: /the login flow/ })).toHaveAttribute(
      'target',
      '_blank'
    );
  },
};

export const BotCommentMarkdownDark: Story = {
  ...BotCommentMarkdown,
  globals: { theme: 'dark' },
};
