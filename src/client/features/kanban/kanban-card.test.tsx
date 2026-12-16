// @vitest-environment jsdom

import { createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actFlushSync } from '@/test-utils/react-act';
import { KanbanCard, shortBranchName, type WorkspaceWithKanban } from './kanban-card';

vi.mock('@phosphor-icons/react/dist/csr/Archive', () => ({ ArchiveIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/DotOutline', () => ({ DotOutlineIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/GitBranch', () => ({ GitBranchIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/GitPullRequest', () => ({
  GitPullRequestIcon: () => null,
}));
vi.mock('@phosphor-icons/react/dist/csr/Pencil', () => ({ PencilIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/Play', () => ({ PlayIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/TreeStructure', () => ({ TreeStructureIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/Warning', () => ({ WarningIcon: () => null }));

vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) =>
    createElement('a', { href: to }, children),
}));

vi.mock('@/client/features/workspace/pr-state-badge', () => ({
  PrStateBadge: () => createElement('span', null, 'PR'),
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({
    asChild,
    children,
    ...props
  }: import('react').ButtonHTMLAttributes<HTMLButtonElement> & { asChild?: boolean }) =>
    asChild ? children : createElement('button', props, children),
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
  CardContent: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', { ...props, 'data-testid': 'card-content' }, children),
  CardHeader: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
  CardTitle: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
}));

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  TooltipContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  TooltipTrigger: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));

const archiveDialogMock = vi.hoisted(() =>
  vi.fn(
    (props: {
      open: boolean;
      archiveIncomplete?: boolean;
      childCount: {
        activeChildCount: number;
        childCountStatus: string;
        retryChildCount: () => void;
      };
    }) =>
      props.open
        ? `archive dialog: archiveIncomplete=${String(props.archiveIncomplete)} children=${props.childCount.activeChildCount} ${props.childCount.childCountStatus}`
        : null
  )
);
const retryChildCount = vi.hoisted(() => vi.fn());
// Children are counted only while the confirmation is open.
const knownChildCount = vi.hoisted(() => (_workspace: unknown, confirming: boolean) => ({
  activeChildCount: confirming ? 2 : 0,
  childCountStatus: 'ready' as 'loading' | 'error' | 'ready',
  retryChildCount,
}));
const archiveChildCountMock = vi.hoisted(() => vi.fn(knownChildCount));

vi.mock('@/client/features/workspace', async () => ({
  WorkspaceParentLink: (
    await vi.importActual<typeof import('@/client/features/workspace')>(
      '@/client/features/workspace'
    )
  ).WorkspaceParentLink,
  WorkspaceFamilyMenu: () => createElement('button', { type: 'button' }, 'Family'),
  ArchiveWorkspaceDialog: archiveDialogMock,
  useArchiveChildCount: archiveChildCountMock,
  RatchetToggleButton: () =>
    createElement('button', { type: 'button', 'aria-label': 'PR updates' }),
}));

const baseWorkspace = {
  id: 'ws-1',
  name: 'Workspace',
  branchName: null,
  prUrl: null,
  prNumber: null,
  prState: 'NONE',
  prCiStatus: 'UNKNOWN',
  status: 'READY',
  kanbanColumn: 'DONE',
  isWorking: false,
  initErrorMessage: null,
  ratchetEnabled: true,
  ratchetState: 'IDLE',
  isArchived: false,

  sessionSummaries: [],
  pendingRequestType: null,
  statusReason: {
    code: 'IDLE',
    label: 'No action needed',
    tone: 'neutral',
    needsUser: false,
  },
} as unknown as WorkspaceWithKanban;

function renderCard(
  workspace: WorkspaceWithKanban,
  onCardClick?: () => void,
  unreadCount?: number,
  onArchive?: (workspaceId: string) => void
): { container: HTMLDivElement; root: Root } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  actFlushSync(() => {
    root.render(
      createElement(
        'div',
        { onClick: onCardClick },
        createElement(KanbanCard, {
          workspace,
          projectSlug: 'project',
          unreadCount,
          onArchive,
        })
      )
    );
  });

  return { container, root };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });
});

afterEach(() => {
  archiveChildCountMock.mockImplementation(knownChildCount);
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('KanbanCard', () => {
  it('keeps parent navigation separate from the card link', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      creationSource: 'CHILD_WORKSPACE',
      parentWorkspace: {
        id: 'parent',
        name: 'Authentication refactor',
        projectId: 'api',
        projectName: 'API',
        projectSlug: 'api',
      },
    });
    const parentLink = container.querySelector('a[href="/projects/api/workspaces/parent"]');
    expect(parentLink?.textContent).toContain('Authentication refactor');
    expect(container.querySelector('a a')).toBeNull();
    expect(container.querySelector('a button')).toBeNull();
    expect(container.querySelector('a[href="/projects/project/workspaces/ws-1"]')).not.toBeNull();
    actFlushSync(() => root.unmount());
    container.remove();
  });
  it.each(['PERIODIC_TASK', 'MANUAL', 'CHILD_WORKSPACE'] as const)(
    'checks agent icon visibility for %s cards',
    (creationSource) => {
      const { container, root } = renderCard({ ...baseWorkspace, creationSource });
      const icon = container.querySelector('[role="img"][aria-label="Automation workspace"]');

      if (creationSource === 'PERIODIC_TASK') {
        expect(icon).not.toBeNull();
        expect(icon?.parentElement?.textContent).toContain(baseWorkspace.name);
      } else {
        expect(icon).toBeNull();
      }

      actFlushSync(() => root.unmount());
      container.remove();
    }
  );

  it('shows no status for an idle workspace, since "No action needed" is no news', () => {
    const { container, root } = renderCard(baseWorkspace);
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(0);
    expect(container.textContent).not.toContain('No action needed');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('uses the canonical status chip for setup', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      status: 'PROVISIONING',
      statusReason: {
        code: 'SETTING_UP',
        label: 'Setting up workspace',
        tone: 'working',
        needsUser: false,
      },
    });
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Setting up workspace');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('renders CI Running once instead of separate status-reason and CI rows', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      prUrl: 'https://github.com/example/repo/pull/42',
      prNumber: 42,
      prState: 'OPEN',
      prCiStatus: 'PENDING',
      statusReason: {
        code: 'WAITING_FOR_CI',
        label: 'Waiting for CI',
        tone: 'waiting',
        needsUser: false,
      },
    });
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('CI Running');
    expect(
      container.querySelector('a[href="https://github.com/example/repo/pull/42/checks"]')
        ?.textContent
    ).toBe('View checks');
    expect(container.textContent).not.toContain('Your turn');
    expect(container.textContent).not.toContain('Waiting for CI');
    expect(container.textContent).not.toMatch(/\bCI\b(?! Running)/);

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('keeps paused PR updates actionable in the workspace', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      kanbanColumn: 'WAITING',
      prUrl: 'https://github.com/example/repo/pull/42',
      prNumber: 42,
      prState: 'OPEN',
      statusReason: {
        code: 'PR_UPDATES_PAUSED',
        label: 'Resume PR updates',
        tone: 'waiting',
        needsUser: true,
      },
    });
    expect(container.textContent).toContain('Your turn');
    expect(
      [...container.querySelectorAll('a')]
        .find((link) => link.textContent === 'Open workspace')
        ?.getAttribute('href')
    ).toBe('/projects/project/workspaces/ws-1');
    expect(container.textContent).not.toContain('View PR');
    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('renders the canonical session-error chip with its detailed message', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      statusReason: {
        code: 'SESSION_ERROR',
        label: 'Session error',
        tone: 'danger',
        needsUser: true,
      },
      sessionSummaries: [
        {
          sessionId: 'session-1',
          name: null,
          workflow: null,
          model: null,
          persistedStatus: 'FAILED',
          runtimePhase: 'error',
          processState: 'stopped',
          activity: 'IDLE',
          updatedAt: '2026-05-29T00:00:00.000Z',
          lastExit: null,
          errorMessage: 'Session crashed',
        },
      ],
    });
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Session error');
    expect(container.textContent).toContain('Session crashed');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('renders an agent-working reason as the canonical chip', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      isWorking: true,
      statusReason: {
        code: 'AGENT_WORKING',
        label: 'Agent working',
        tone: 'working',
        needsUser: false,
      },
    });
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Agent working');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('shows pending permission on the card and links to the workspace', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      pendingRequestType: 'permission_request',
      statusReason: {
        code: 'NEEDS_PERMISSION',
        label: 'Needs permission',
        tone: 'attention',
        needsUser: true,
      },
    });
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');

    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Needs permission');
    expect(container.textContent).toContain('Your turn');
    expect(container.textContent).toContain('Review request');
    expect(
      container.querySelector('a[href="/projects/project/workspaces/ws-1"]')?.textContent
    ).toBe(baseWorkspace.name);

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('names an incomplete archive and offers archiving again in plain view', () => {
    const onArchive = vi.fn();
    const { container, root } = renderCard(
      {
        ...baseWorkspace,
        status: 'FAILED',
        initErrorMessage: 'Archive incomplete: worktree is locked. Archive again to finish.',
        statusReason: {
          code: 'ARCHIVE_INCOMPLETE',
          label: 'Archive incomplete',
          tone: 'danger',
          needsUser: true,
        },
      },
      undefined,
      undefined,
      onArchive
    );
    const chips = container.querySelectorAll('[data-testid="kanban-status-chip"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toBe('Archive incomplete');
    // No FAILED lifecycle badge (mocked as its status) beside the chip.
    expect(container.textContent).not.toContain('FAILED');
    expect(container.textContent).toContain(
      'The last archive stopped partway. Archive again to finish.'
    );

    const archive = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive again"]'
    );
    expect(archive).not.toBeNull();
    expect(archive?.className).not.toContain('hover-reveal');
    actFlushSync(() => archive?.click());
    expect(onArchive).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      'archive dialog: archiveIncomplete=true children=2 ready'
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('keeps the ordinary archive button revealed on hover with the ordinary dialog', () => {
    const { container, root } = renderCard(baseWorkspace, undefined, undefined, vi.fn());

    expect(container.textContent).not.toContain('Archive again to finish');
    const archive = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive workspace"]'
    );
    expect(archive?.className).toContain('hover-reveal');
    expect(archiveChildCountMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'ws-1' }),
      false
    );
    actFlushSync(() => archive?.click());
    expect(archiveChildCountMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'ws-1' }),
      true
    );
    expect(container.textContent).toContain(
      'archive dialog: archiveIncomplete=false children=2 ready'
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('hands the dialog an unknown child count and its retry', () => {
    archiveChildCountMock.mockImplementation((_workspace, confirming) => ({
      activeChildCount: 0,
      childCountStatus: confirming ? 'error' : 'ready',
      retryChildCount,
    }));
    const { container, root } = renderCard(baseWorkspace, undefined, undefined, vi.fn());
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Archive workspace"]')?.click()
    );
    expect(container.textContent).toContain('children=0 error');
    archiveDialogMock.mock.lastCall?.[0].childCount.retryChildCount();
    expect(retryChildCount).toHaveBeenCalledOnce();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it.each([
    ['MERGED', null],
    ['CLOSED', null],
    ['MERGED', { total: 1, additions: 1, deletions: 0, hasUncommitted: true }],
  ] as const)(
    'asks before archiving a %s PR without a confirmed clean worktree %#',
    (prState, gitStats) => {
      const onArchive = vi.fn();
      const { container, root } = renderCard(
        { ...baseWorkspace, kanbanColumn: 'DONE', prState, gitStats },
        undefined,
        undefined,
        onArchive
      );
      actFlushSync(() =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Archive workspace"]')
          ?.click()
      );
      expect(onArchive).not.toHaveBeenCalled();
      expect(container.textContent).toContain('archive dialog');

      actFlushSync(() => root.unmount());
      container.remove();
    }
  );

  it.each(['MERGED', 'CLOSED'] as const)(
    'archives a clean %s PR at once without asking or counting children',
    (prState) => {
      const onArchive = vi.fn();
      const { container, root } = renderCard(
        {
          ...baseWorkspace,
          kanbanColumn: 'DONE',
          prState,
          gitStats: { total: 0, additions: 0, deletions: 0, hasUncommitted: false },
        },
        undefined,
        undefined,
        onArchive
      );
      actFlushSync(() =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label="Archive workspace"]')
          ?.click()
      );
      expect(onArchive).toHaveBeenCalledExactlyOnceWith('ws-1');
      expect(archiveChildCountMock).not.toHaveBeenCalledWith(expect.anything(), true);
      expect(container.textContent).not.toContain('archive dialog');

      actFlushSync(() => root.unmount());
      container.remove();
    }
  );

  it('links a GitHub issue in a new tab without the card acting on the click', () => {
    const onCardClick = vi.fn();
    const { container, root } = renderCard(
      {
        ...baseWorkspace,
        githubIssueNumber: 1905,
        githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      },
      onCardClick
    );
    const link = container.querySelector<HTMLAnchorElement>('a[aria-label="Open issue #1905"]');

    expect(container.textContent).toContain('#1905');
    expect(container.querySelector('[data-testid="card-content"]')).not.toBeNull();
    expect(link?.getAttribute('href')).toBe('https://github.com/example/repo/issues/1905');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');

    // jsdom cannot open a tab; cancel the navigation and check only propagation.
    link?.addEventListener('click', (event) => event.preventDefault());
    link?.click();

    expect(onCardClick).not.toHaveBeenCalled();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('renders linked issue and pull request links on one metadata row', () => {
    const onCardClick = vi.fn();
    const { container, root } = renderCard(
      {
        ...baseWorkspace,
        githubIssueNumber: 1905,
        githubIssueUrl: 'https://github.com/example/repo/issues/1905',
        branchName: 'feature/card-style',
        prUrl: 'https://github.com/example/repo/pull/57',
        prNumber: 57,
        prState: 'DRAFT',
      },
      onCardClick
    );
    const row = container.querySelector('[data-testid="issue-pr-row"]');
    const links = [...(row?.querySelectorAll('a') ?? [])];

    expect(row?.textContent).toContain('#1905');
    expect(row?.textContent).toContain('#57');
    // The PR leads with its state; its link names both.
    expect(row?.querySelector('a[aria-label="Open pull request #57: Draft"]')).not.toBeNull();
    expect(row?.querySelector('[data-pr-state="DRAFT"]')).not.toBeNull();
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://github.com/example/repo/issues/1905',
      'https://github.com/example/repo/pull/57',
    ]);
    // The branch shares the line, without the prefix every card repeats.
    const branch = row?.nextElementSibling;
    expect(branch?.textContent).toBe('card-style');
    expect(branch?.getAttribute('title')).toBe('feature/card-style');

    for (const link of links) {
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
    }
    expect(onCardClick).not.toHaveBeenCalled();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it.each([
    ['owner/topic', 'topic'],
    ['owner/feature/topic', 'feature/topic'],
    ['main', 'main'],
    ['/leading', '/leading'],
    ['trailing/', 'trailing/'],
  ])('shortens branch %s to %s', (branchName, short) => {
    expect(shortBranchName(branchName)).toBe(short);
  });

  it.each([
    ['MERGED', 'MERGED', 'Merged', 'merged'],
    ['CLOSED', 'PR_CLOSED', 'PR closed', 'danger'],
  ] as const)(
    'leaves a %s status to the PR icon instead of repeating it as a chip',
    (prState, code, label, tone) => {
      const statusReason = { code, label, tone, needsUser: false };
      const withPr = renderCard({
        ...baseWorkspace,
        prUrl: 'https://github.com/example/repo/pull/57',
        prNumber: 57,
        prState,
        statusReason,
      });
      expect(withPr.container.querySelector('[data-testid="kanban-status-chip"]')).toBeNull();
      expect(withPr.container.querySelector(`[data-pr-state="${prState}"]`)).not.toBeNull();
      actFlushSync(() => withPr.root.unmount());
      withPr.container.remove();

      // Without a PR on the card, the chip is the only place the state shows.
      const withoutPr = renderCard({ ...baseWorkspace, statusReason });
      expect(
        withoutPr.container.querySelector('[data-testid="kanban-status-chip"]')?.textContent
      ).toBe(label);
      actFlushSync(() => withoutPr.root.unmount());
      withoutPr.container.remove();
    }
  );

  it('puts Archive, the markers and the wrench on the title line, in that order', () => {
    const { container, root } = renderCard(
      { ...baseWorkspace, kanbanColumn: 'WAITING' },
      undefined,
      3,
      vi.fn()
    );
    // The title line holds the title (whose link names the workspace) and its end.
    const titleLine = container.querySelector('[data-testid="card-content"]')?.firstElementChild;
    expect(titleLine?.textContent).toContain(baseWorkspace.name);
    const archive = titleLine?.querySelector('button[aria-label="Archive workspace"]');
    const badge = titleLine?.querySelector('[role="img"][aria-label="3 unread inbox messages"]');
    const wrench = titleLine?.querySelector('button[aria-label="PR updates"]');
    expect(archive).toBeTruthy();
    expect(badge).toBeTruthy();
    expect(wrench).toBeTruthy();

    // Archive, often hidden until hover, leads, so the markers sit beside the wrench in the corner.
    expect(
      archive!.compareDocumentPosition(badge!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(badge!.compareDocumentPosition(wrench!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('nests no control inside the stretched card link', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      prUrl: 'https://github.com/example/repo/pull/57',
      prNumber: 57,
      prState: 'OPEN',
    });
    const controls = [...container.querySelectorAll('a, button')];

    expect(container.querySelector('a[href="/projects/project/workspaces/ws-1"]')).not.toBeNull();
    expect(controls.length).toBeGreaterThan(2);
    expect(controls.every((control) => control.parentElement?.closest('a, button') === null)).toBe(
      true
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('links a Linear issue from card metadata', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
    });

    expect(container.textContent).toContain('ENG-42');
    expect(container.querySelector('a[aria-label="Open issue ENG-42"]')?.getAttribute('href')).toBe(
      'https://linear.app/example/issue/ENG-42'
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('prefers a complete Linear link when both issue providers are present', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
    });

    expect(container.textContent).toContain('ENG-42');
    expect(container.textContent).not.toContain('#1905');
    expect(container.querySelector('a[aria-label="Open issue ENG-42"]')?.getAttribute('href')).toBe(
      'https://linear.app/example/issue/ENG-42'
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('does not render an issue identifier without its URL', () => {
    const { container, root } = renderCard({
      ...baseWorkspace,
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: null,
    });

    expect(container.textContent).not.toContain('ENG-42');
    expect(container.querySelector('[data-testid="card-content"]')).not.toBeNull();

    actFlushSync(() => root.unmount());
    container.remove();
  });
});

it('shows unread inbox mail on the card even without other metadata', () => {
  const { container, root } = renderCard(baseWorkspace, undefined, 7);
  expect(container.querySelector('[aria-label="7 unread inbox messages"]')).not.toBeNull();
  actFlushSync(() => root.unmount());
});
