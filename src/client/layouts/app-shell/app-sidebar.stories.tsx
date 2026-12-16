import type { Meta, StoryObj } from '@storybook/react';
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import {
  IssueRefreshRecoveryFixture,
  exerciseIssueRefreshRecovery,
} from '@/client/components/project-issues-recovery.story-fixtures';
import { trpc } from '@/client/data/trpc';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { removeStorageItem } from '@/client/lib/browser-storage';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import { SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { AppSidebar } from './app-sidebar';

type State =
  | 'decision-ready'
  | 'async-question'
  | 'board-counts'
  | 'healthy'
  | 'failed'
  | 'loading'
  | 'load-error'
  | 'refresh-error'
  | 'empty'
  | 'project-switch'
  | 'issues-empty'
  | 'issues-ready'
  | 'issues-error'
  | 'issues-disconnected'
  | 'issues-recovery'
  | 'workspace-links';

/** Moves Storybook's shared MemoryRouter to the story's route before rendering. */
function AtRoute({ path, children }: { path: string; children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    // A second navigation to the same path closes the newly opened phone drawer.
    if (pathname !== path) {
      void navigate(path, { replace: true });
    }
  }, [navigate, path, pathname]);
  return pathname === path ? children : null;
}

function OpenMobileSheet() {
  const { setOpenMobile } = useSidebar();
  useEffect(() => setOpenMobile(true), [setOpenMobile]);
  return null;
}

// Observe the sidebar's query without starting another request.
function IssueQueryStatus({ projectId }: { projectId: string }) {
  const query = trpc.github.listIssuesForProject.useQuery({ projectId }, { enabled: false });
  return (
    <output aria-label="Issue query status" className="sr-only">
      {query.status}
    </output>
  );
}

function getLinkedStoryWorkspaces() {
  const base = (id: string, name: string) => ({
    ...createOptimisticWorkspaceSummary({
      id,
      projectId: 'factory',
      name,
      ratchetEnabled: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
    kanbanColumn: 'WAITING' as const,
  });
  return [
    {
      ...base('workspace-1', 'Fix login redirect'),
      branchName: 'fix-login-redirect',
      statusReason: {
        code: 'NEEDS_ANSWER' as const,
        label: 'Review the login redirect',
        tone: 'attention' as const,
        needsUser: true,
      },
      githubIssueNumber: 42,
      githubIssueUrl: 'https://github.com/acme/repo/issues/42',
      prs: [
        {
          id: 'pr-57',
          url: 'https://github.com/acme/repo/pull/57',
          number: 57,
          title: 'Fix login redirect',
          headRefName: 'fix-login-redirect',
          baseRefName: 'main',
          state: 'OPEN' as const,
          reviewState: null,
          ciStatus: 'PENDING' as const,
          hasMergeConflict: false,
          syncedAt: null,
        },
      ],
    },
    {
      // Both providers set: the label and the link are both Linear's.
      ...base('workspace-2', 'Add SSO configuration'),
      branchName: 'add-sso',
      statusReason: {
        code: 'NEEDS_ANSWER' as const,
        label: 'Choose a sign-in provider',
        tone: 'attention' as const,
        needsUser: true,
      },
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/acme/repo/issues/1905',
      linearIssueId: 'linear-42',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/acme/issue/ENG-42',
    },
  ];
}

function getStoryWorkspaces(state: State) {
  if (state === 'loading' || state === 'load-error') {
    return undefined;
  }
  if (state === 'decision-ready') {
    const timestamp = '2026-12-01T10:00:00.000Z';
    return getStoryWorkspacesForCounts().map((workspace) =>
      workspace.kanbanColumn === 'WAITING'
        ? {
            ...workspace,
            name: 'Workflow audit',
            status: 'READY' as const,
            isWorking: false,
            statusReason: {
              code: 'TURN_ACTION' as const,
              label: 'Remove the redundant checks?',
              tone: 'attention' as const,
              needsUser: true,
            },
            sessionSummaries: [
              {
                sessionId: 'audit',
                name: null,
                model: null,
                workflow: null,
                lastExit: null,
                persistedStatus: 'IDLE' as const,
                runtimePhase: 'idle' as const,
                processState: 'alive' as const,
                activity: 'IDLE' as const,
                updatedAt: timestamp,
                inferredAction: {
                  kind: 'decision' as const,
                  turnId: 'answer',
                  sourceMessageId: 'report',
                  timestamp,
                  text: 'Remove the redundant checks?',
                },
              },
            ],
          }
        : workspace
    );
  }
  if (state === 'async-question') {
    const updatedAt = '2026-12-01T10:00:00.000Z';
    return [
      {
        ...createOptimisticWorkspaceSummary({
          id: 'workspace-async',
          projectId: 'factory',
          name: 'Release notes',
          ratchetEnabled: true,
        }),
        kanbanColumn: 'WAITING' as const,
        isWorking: true,
        pendingRequestType: 'user_question' as const,
        sessionSummaries: [
          {
            sessionId: 'session',
            name: null,
            model: null,
            workflow: null,
            lastExit: null,
            persistedStatus: 'RUNNING' as const,
            runtimePhase: 'running' as const,
            processState: 'alive' as const,
            activity: 'WORKING' as const,
            updatedAt,
            pendingRequestType: 'user_question' as const,
            pendingTarget: {
              requestId: 'question',
              timestamp: updatedAt,
              delivery: 'async' as const,
              preview: 'Include migration examples?',
            },
          },
        ],
        statusReason: {
          code: 'NEEDS_ANSWER' as const,
          label: 'Needs your answer',
          tone: 'attention' as const,
          needsUser: true,
        },
      },
      ...getStoryWorkspacesForCounts()
        .filter((row) => row.kanbanColumn !== 'WAITING')
        .map((row, index) => {
          const name = ['Sign-in redirect', 'Database migration', 'Webhook retries'][index]!;
          const summary = [
            'Testing expired sessions',
            'Checking existing records',
            'Fixed duplicate delivery',
          ][index]!;
          return {
            ...row,
            name,
            isWorking: row.kanbanColumn === 'WORKING',
            conversationSummary: {
              title: name,
              branch: 'feature',
              summary,
              sidebarSummary: summary,
              generatedAt: updatedAt,
              sourceSessionId: row.id,
              sourceMessageId: 'reply',
            },
          };
        }),
    ];
  }
  if (state === 'workspace-links') {
    return getLinkedStoryWorkspaces();
  }
  if (state !== 'board-counts' && state !== 'refresh-error') {
    return [];
  }
  return getStoryWorkspacesForCounts();
}

function getStoryWorkspacesForCounts() {
  return (['WORKING', 'WORKING', 'WAITING', 'DONE'] as const).map((kanbanColumn, index) => ({
    ...createOptimisticWorkspaceSummary({
      id: `workspace-${index}`,
      projectId: 'factory',
      name: `Workspace ${index + 1}`,
      ratchetEnabled: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
    kanbanColumn,
  }));
}

function getStoryWorkspacesError(state: State): Pick<AppNavigationData, 'serverWorkspacesError'> {
  return state === 'load-error' || state === 'refresh-error'
    ? {
        serverWorkspacesError: {
          message: 'Failed to fetch',
          isRetrying: false,
          retry: () => undefined,
        },
      }
    : {};
}

function SidebarStory({
  state,
  path = '/',
  mobileOpen = false,
}: {
  state: State;
  path?: string;
  mobileOpen?: boolean;
}) {
  const [switched, setSwitched] = useState(false);
  const summary =
    state === 'loading' || switched
      ? undefined
      : {
          totalCount: state === 'empty' ? 0 : 3,
          failedCount: state === 'failed' ? 1 : 0,
        };
  const navData: AppNavigationData = {
    projects: undefined,
    projectsError: null,
    refetchProjects: () => Promise.reject(new Error('Static fixture')),
    selectedProjectSlug: switched ? 'other' : 'factory',
    selectedProjectId: switched ? 'other' : 'factory',
    selectProjectSlug: () => undefined,
    issueProvider: 'GITHUB',
    serverWorkspaces: getStoryWorkspaces(state),
    ...getStoryWorkspacesError(state),
    reviewCount: 0,
    agentsSummary: summary,
    currentWorkspaceId: undefined,
  };
  const content = (
    <>
      {['issues-empty', 'issues-disconnected', 'issues-error'].includes(state) ? (
        <IssueQueryStatus projectId={switched ? 'other' : 'factory'} />
      ) : null}
      {state === 'project-switch' ? (
        <button type="button" onClick={() => setSwitched((value) => !value)}>
          Switch project
        </button>
      ) : null}
      <AtRoute path={path}>
        <SidebarProvider className="h-[640px] min-h-0">
          {mobileOpen ? <OpenMobileSheet /> : null}
          <AppNavigationDataProvider value={navData}>
            <AppSidebar />
          </AppNavigationDataProvider>
        </SidebarProvider>
      </AtRoute>
    </>
  );
  return state === 'issues-recovery' ? (
    <IssueRefreshRecoveryFixture projectId="factory">{content}</IssueRefreshRecoveryFixture>
  ) : (
    <StoryTrpcProvider
      handlers={{
        'github.listIssuesForProject': () => ({
          issues:
            state === 'issues-ready'
              ? [
                  {
                    number: 42,
                    title: 'Fix login redirect',
                    url: 'https://github.com/acme/repo/issues/42',
                    createdAt: '2026-11-01T12:00:00Z',
                    author: { login: 'octocat' },
                  },
                ]
              : [],
          error:
            state === 'issues-error'
              ? 'GitHub is unavailable'
              : state === 'issues-disconnected'
                ? 'Project is not linked to a GitHub repository'
                : null,
        }),
        'userSettings.get': () => ({ defaultSessionProvider: 'CLAUDE', ratchetEnabled: false }),
      }}
    >
      {content}
    </StoryTrpcProvider>
  );
}
const meta = {
  title: 'Navigation/AppSidebar',
  component: SidebarStory,
  render: (args) => <SidebarStory key={`${args.state}:${args.path ?? '/'}`} {...args} />,
  args: { state: 'healthy' },
  // Done remembers its expansion per project; start every story collapsed.
  beforeEach: () => {
    for (const projectId of ['factory', 'other']) {
      removeStorageItem(`sidebar-done-expanded:${projectId}`);
    }
  },
  argTypes: {
    state: {
      control: 'select',
      options: [
        'decision-ready',
        'async-question',
        'board-counts',
        'healthy',
        'failed',
        'loading',
        'load-error',
        'refresh-error',
        'empty',
        'project-switch',
        'issues-empty',
        'issues-ready',
        'issues-error',
        'issues-disconnected',
        'issues-recovery',
        'workspace-links',
      ],
    },
  },
} satisfies Meta<typeof SidebarStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Healthy: Story = {};
export const Failed: Story = { args: { state: 'failed' } };
export const Loading: Story = { args: { state: 'loading' } };
export const Empty: Story = { args: { state: 'empty' } };
/** A failed list load reads as an error with Retry, never as empty groups. */
export const WorkspacesLoadError: Story = {
  args: { state: 'load-error' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Couldn't load workspaces")).toBeVisible();
    await expect(canvas.queryByText('No active workspaces')).toBeNull();
  },
};
/** Cached rows stay after a failed refresh, under a Retry notice. */
export const WorkspacesRefreshError: Story = {
  args: { state: 'refresh-error' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('link', { name: /Workspace 1/ })).toBeVisible();
    await expect(canvas.getByText("Couldn't refresh workspaces.")).toBeVisible();
  },
};
export const ProjectSwitch: Story = { args: { state: 'project-switch' } };

export const NewWorkspaceImageDrop: Story = {
  play: ({ canvasElement }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['image'], 'reference.png', { type: 'image/png' }));
    const target = canvasElement.querySelector('[data-sidebar="content"]');
    if (!target) {
      throw new Error('Sidebar workspace content not found');
    }
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
  },
};

const boardHref = '/projects/factory/workspaces';

export const DecisionReady: Story = {
  args: { state: 'decision-ready', path: boardHref },
  play: async ({ canvasElement }) => {
    const screen = within(canvasElement);
    await expect(await screen.findByRole('link', { name: 'Workflow audit' })).toHaveAttribute(
      'href',
      '/projects/factory/workspaces/workspace-2?session=audit&message=report'
    );
    await expect(screen.getByRole('button', { name: 'Mark done' })).toBeVisible();
    const done = screen.getByRole('button', { name: 'Done' });
    await expect(done).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(done);
    await expect(screen.getByRole('link', { name: 'Workspace 4' })).toBeVisible();
  },
};

export const AsyncQuestion: Story = {
  args: { state: 'async-question', path: boardHref },
  play: async ({ canvasElement }) => {
    const screen = within(canvasElement.ownerDocument.body);
    await expect(await screen.findByText('Include migration examples?')).toBeVisible();
    await expect(screen.getByRole('img', { name: 'Question open, still working' })).toBeVisible();
    await expect(screen.getAllByRole('link', { name: 'Release notes' })).toHaveLength(1);
    await expect(screen.getByRole('img', { name: 'Unread request' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Mark done' })).not.toBeInTheDocument();
  },
};
export const AsyncQuestionPhone: Story = {
  ...AsyncQuestion,
  args: { ...AsyncQuestion.args, mobileOpen: true },
  globals: { viewport: { value: 'phone', isRotated: false } },
};

/** Board is the project landing page and the first project link in the footer. */
export const BoardActive: Story = {
  args: { path: boardHref },
  play: async ({ canvasElement }) => {
    const board = await within(canvasElement).findByRole('link', { name: 'Board' });
    await expect(board).toHaveAttribute('href', boardHref);
    await expect(board).toHaveAttribute('aria-current', 'page');
    await expect(board).toHaveAttribute('data-active', 'true');
    await expect(board).toHaveAccessibleDescription('Needs attention 0 Working 0');
  },
};

export const BoardCounts: Story = {
  args: { path: boardHref, state: 'board-counts' },
  play: async ({ canvasElement }) => {
    const board = await within(canvasElement).findByRole('link', { name: 'Board' });
    await expect(board).toHaveAccessibleDescription('Needs attention 1 Working 2');
    const chips = board.querySelectorAll('[data-variant]');
    await expect(chips[0]).toHaveAttribute('data-variant', 'warning');
    await expect(chips[0]).toHaveTextContent(/^1$/);
    await expect(chips[1]).toHaveAttribute('data-variant', 'secondary');
    await expect(chips[1]).toHaveTextContent(/^2$/);
    await userEvent.hover(board);
    const page = within(document.body);
    await expect(await page.findByRole('tooltip')).toHaveTextContent(
      'Needs attention 1 · Working 2'
    );
    await userEvent.unhover(board);
    await waitFor(async () => {
      await expect(page.queryByRole('tooltip')).not.toBeInTheDocument();
    });
    board.focus();
    await expect(board).toHaveFocus();
    await expect(await page.findByRole('tooltip')).toHaveTextContent(
      'Needs attention 1 · Working 2'
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(async () => {
      await expect(page.queryByRole('tooltip')).not.toBeInTheDocument();
    });
  },
};

export const BoardCountsLoading: Story = {
  args: { path: boardHref, state: 'loading' },
  play: async ({ canvasElement }) => {
    const board = await within(canvasElement).findByRole('link', { name: 'Board' });
    await expect(board).toHaveTextContent(/^Board$/);
    await expect(board).not.toHaveAttribute('aria-describedby');
  },
};

export const BoardCountsDifferentProject: Story = {
  args: { path: '/projects/other/settings', state: 'board-counts' },
  play: async ({ canvasElement }) => {
    const board = await within(canvasElement).findByRole('link', { name: 'Board' });
    await expect(board).toHaveAttribute('href', '/projects/other/workspaces');
    await expect(board).toHaveTextContent(/^Board$/);
    await expect(board).not.toHaveAttribute('aria-describedby');
  },
};

/** On workspace detail the workspace row is current, not Board, despite the shared URL prefix. */
export const BoardInactiveOnWorkspace: Story = {
  args: { path: `${boardHref}/workspace-1` },
  play: async ({ canvasElement }) => {
    const board = await within(canvasElement).findByRole('link', { name: 'Board' });
    await expect(board).not.toHaveAttribute('aria-current');
    await expect(board).toHaveAttribute('data-active', 'false');
  },
};

/**
 * The workspace name is the row's link and covers the row; the issue link and
 * PR menu sit beside it, never inside it.
 */
export const WorkspaceRowLinks: Story = {
  args: { state: 'workspace-links', path: `${boardHref}/workspace-1` },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = await canvas.findByRole('link', { name: 'Fix login redirect' });
    await expect(row).toHaveAttribute('href', `${boardHref}/workspace-1`);
    // The name link covers the row: a click on the action text lands on it.
    const detail = canvas.getByText('Review the login redirect').getBoundingClientRect();
    await expect(
      canvasElement.ownerDocument
        .elementFromPoint(detail.left + detail.width / 2, detail.top + detail.height / 2)
        ?.closest('a')
    ).toBe(row);
    await expect(canvas.getByRole('link', { name: 'Open issue #42' })).toHaveAttribute(
      'href',
      'https://github.com/acme/repo/issues/42'
    );
    await expect(canvas.getByRole('link', { name: 'Open issue ENG-42' })).toHaveAttribute(
      'href',
      'https://linear.app/acme/issue/ENG-42'
    );
    await expect(canvas.getByRole('button', { name: /^Pull requests: / })).toBeVisible();
    await expect(
      [...canvasElement.querySelectorAll('a, button')].filter(
        (control) => control.parentElement?.closest('a, button') !== null
      )
    ).toEqual([]);
  },
};

export const WorkspaceRowLinksDark: Story = { ...WorkspaceRowLinks, globals: { theme: 'dark' } };

/** Phones show the same footer, including Board, in the full-screen navigation sheet. */
export const MobileSheet: Story = {
  args: { path: `${boardHref}/workspace-1`, mobileOpen: true, state: 'board-counts' },
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  parameters: { layout: 'fullscreen' },
  play: async ({ canvasElement }) => {
    const sheet = await within(canvasElement.ownerDocument.body).findByRole('dialog');
    await expect(within(sheet).getByRole('link', { name: 'Board' })).toHaveAccessibleDescription(
      'Needs attention 1 Working 2'
    );
    await expect(within(sheet).getByRole('link', { name: 'Board' })).toHaveAttribute(
      'href',
      boardHref
    );
  },
};

/** Assigned issues follow all workspace groups so active work stays at the top. */
export const TodoLaunch: Story = {
  args: { state: 'issues-ready' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const primary = await canvas.findByRole('button', { name: 'Start Fix login redirect' });
    await expect(
      [...canvasElement.querySelectorAll('[data-sidebar="group-label"]')].map(
        (label) => label.textContent
      )
    ).toEqual(['Needs attention', 'Working', 'Done', 'Todo']);
    await expect(canvas.getByRole('link', { name: 'Open #42 externally' })).toHaveAttribute(
      'target',
      '_blank'
    );
    await userEvent.click(primary);
    const sheet = within(await within(document.body).findByRole('dialog', { name: 'Start issue' }));
    const ratchet = await sheet.findByRole('button', { name: 'PR updates' });
    await expect(sheet.queryByText('Ratchet', { exact: true })).not.toBeInTheDocument();
    await waitFor(async () => {
      await expect(ratchet).toBeEnabled();
    });
    const wasPressed = ratchet.getAttribute('aria-pressed') === 'true';
    await userEvent.click(ratchet);
    await expect(ratchet).toHaveAttribute('aria-pressed', String(!wasPressed));
    await userEvent.click(ratchet);
    await expect(ratchet).toHaveAttribute('aria-pressed', String(wasPressed));
  },
};
async function expectTodoHidden(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await waitFor(async () => {
    await expect(canvas.getByLabelText('Issue query status')).toHaveTextContent('success');
  });
  await expect(canvas.queryByText('Todo')).not.toBeInTheDocument();
  await expect(canvas.queryByText('No assigned issues')).not.toBeInTheDocument();
}

export const TodoEmpty: Story = {
  args: { state: 'issues-empty' },
  play: async ({ canvasElement }) => expectTodoHidden(canvasElement),
};
export const TodoDisconnected: Story = {
  args: { state: 'issues-disconnected' },
  play: async ({ canvasElement }) => expectTodoHidden(canvasElement),
};
export const TodoError: Story = {
  args: { state: 'issues-error' },
  play: async ({ canvasElement }) => expectTodoHidden(canvasElement),
};

export const TodoRefreshRecovery: Story = {
  args: { state: 'issues-recovery' },
  play: async ({ canvasElement }) => exerciseIssueRefreshRecovery(canvasElement),
};
