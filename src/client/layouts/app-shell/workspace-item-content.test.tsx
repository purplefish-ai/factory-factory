// @vitest-environment jsdom

import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { within } from 'storybook/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { actFlushSync } from '@/test-utils/react-act';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { WorkspaceItemContent } from './workspace-item-content';

vi.mock('@/client/features/workspace', () => ({ WorkspacePrMenu: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/Clock', () => ({ ClockIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/DotOutline', () => ({ DotOutlineIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/GitBranch', () => ({ GitBranchIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/GitPullRequest', () => ({
  GitPullRequestIcon: () => null,
}));
vi.mock('@phosphor-icons/react/dist/csr/TreeStructure', () => ({ TreeStructureIcon: () => null }));

const baseWorkspace: ServerWorkspace = {
  ...createOptimisticWorkspaceSummary({
    id: 'ws-1',
    projectId: 'project',
    name: 'Workspace',
    ratchetEnabled: true,
  }),
  isWorking: false,
  kanbanColumn: null,
};

function renderContent(
  workspace: ServerWorkspace,
  {
    onParentPointerUp,
    onParentClick,
    unreadCount,
    to,
  }: {
    unreadCount?: number;
    onParentPointerUp?: () => void;
    onParentClick?: () => void;
    to?: string;
  } = {}
): { container: HTMLDivElement; root: Root } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  actFlushSync(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          'div',
          { onPointerUp: onParentPointerUp, onClick: onParentClick },
          createElement(WorkspaceItemContent, { workspace, unreadCount, to })
        )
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
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('WorkspaceItemContent', () => {
  it('shows the workspace unread count beside the name without adding an interactive action', () => {
    const { container, root } = renderContent(baseWorkspace, { unreadCount: 3 });
    expect(within(container).getByRole('img', { name: '3 unread inbox messages' })).toBeDefined();
    expect(container.querySelector('button')).toBeNull();
    actFlushSync(() => root.unmount());
  });
  it('shows the current focus with the full summary and update time available on hover', () => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      conversationSummary: {
        title: 'Login race',
        branch: 'login-race',
        summary: 'Found a login race. Testing the fix.',
        sidebarSummary: 'Testing login',
        generatedAt: '2026-10-31T12:00:00.000Z',
        sourceSessionId: 's',
        sourceMessageId: 'm',
      },
    });
    const summary = within(container).getByText('Testing login');
    expect(summary.getAttribute('title')).toContain('Found a login race. Testing the fix.');
    expect(summary.getAttribute('title')).toContain('Summary updated');
    actFlushSync(() => root.unmount());
  });
  it.each([
    [
      'pull request',
      unsafeCoerce<ServerWorkspace>({
        ...baseWorkspace,
        // Exercise the scalar-only compatibility adapter, without a current selection.
        prs: undefined,
        selectedPr: undefined,
        selectedPrId: undefined,
        prUrl: 'https://github.com/example/repo/pull/42',
        prNumber: 42,
        prState: 'OPEN',
      }),
      'Open pull request #42: Open',
      'https://github.com/example/repo/pull/42',
    ],
    [
      'issue',
      {
        ...baseWorkspace,
        githubIssueNumber: 1905,
        githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      },
      'Open issue #1905',
      'https://github.com/example/repo/issues/1905',
    ],
  ])('links a %s in a new tab without the row acting on the click', (_, workspace, name, href) => {
    const onParentPointerUp = vi.fn();
    const onParentClick = vi.fn();
    const { container, root } = renderContent(workspace, { onParentPointerUp, onParentClick });
    const link = within(container).getByRole('link', { name });

    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('button')).toBeNull();
    // jsdom cannot open a tab; cancel the navigation and check only propagation.
    link.addEventListener('click', (event) => event.preventDefault());
    link.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    link.click();

    expect(onParentPointerUp).not.toHaveBeenCalled();
    expect(onParentClick).not.toHaveBeenCalled();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('labels and opens the Linear issue when a workspace has both issue providers', () => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      githubIssueNumber: 1905,
      githubIssueUrl: 'https://github.com/example/repo/issues/1905',
      linearIssueId: 'linear-uuid',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: 'https://linear.app/example/issue/ENG-42',
    });

    const link = within(container).getByRole('link', { name: 'Open issue ENG-42' });
    expect(link.getAttribute('href')).toBe('https://linear.app/example/issue/ENG-42');
    expect(container.textContent).not.toContain('#1905');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('stretches the workspace name as the row link without nesting the other links in it', () => {
    const { container, root } = renderContent(
      unsafeCoerce<ServerWorkspace>({
        ...baseWorkspace,
        branchName: 'feature/links',
        githubIssueNumber: 1905,
        githubIssueUrl: 'https://github.com/example/repo/issues/1905',
        prs: undefined,
        selectedPr: undefined,
        prUrl: 'https://github.com/example/repo/pull/42',
        prNumber: 42,
        prState: 'OPEN',
      }),
      { to: '/projects/p/workspaces/ws-1' }
    );

    const links = within(container).getAllByRole('link');
    const rowLink = within(container).getByRole('link', { name: 'Workspace' });
    expect(rowLink.getAttribute('href')).toBe('/projects/p/workspaces/ws-1');
    expect(links.map((link) => link.getAttribute('aria-label') ?? link.textContent)).toEqual([
      'Workspace',
      'Open issue #1905',
      'Open pull request #42: Open',
    ]);
    expect(rowLink.querySelector('a, button')).toBeNull();
    expect(links.every((link) => link.parentElement?.closest('a, button') === null)).toBe(true);

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('does not show an issue that has no URL to open', () => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      linearIssueId: 'linear-uuid',
      linearIssueIdentifier: 'ENG-42',
      linearIssueUrl: null,
    });

    expect(container.textContent).not.toContain('ENG-42');
    expect(container.querySelector('a')).toBeNull();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('hides the idle fallback without a conversation summary', () => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      statusReason: {
        code: 'IDLE',
        label: 'No action needed',
        tone: 'neutral',
        needsUser: false,
      },
    });

    expect(container.textContent).toContain('Workspace');
    expect(container.textContent).not.toContain('No action needed');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('renders actionable status reasons', () => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      statusReason: {
        code: 'NEEDS_ANSWER',
        label: 'Needs your answer',
        tone: 'attention',
        needsUser: true,
      },
    });

    expect(container.textContent).toContain('Needs your answer');

    actFlushSync(() => root.unmount());
    container.remove();
  });
});

it.each(['PERIODIC_TASK', 'MANUAL'] as const)(
  'identifies only agent workspace origins with a robot: %s',
  (creationSource) => {
    const { container, root } = renderContent({ ...baseWorkspace, creationSource });
    expect(within(container).queryByRole('img', { name: 'Automation workspace' }) !== null).toBe(
      creationSource === 'PERIODIC_TASK'
    );
    actFlushSync(() => root.unmount());
    container.remove();
  }
);

it.each(['WAITING_FOR_CI', 'SETTING_UP', 'PR_UPDATE_QUEUED'] as const)(
  'does not show agent activity for %s alone',
  (code) => {
    const { container, root } = renderContent({
      ...baseWorkspace,
      kanbanColumn: 'WORKING',
      statusReason: {
        code,
        label: code,
        tone: code === 'SETTING_UP' ? 'working' : 'waiting',
        needsUser: false,
      },
    });
    try {
      expect(container.querySelector('[data-status-tone="working"]')).toBeNull();
    } finally {
      actFlushSync(() => root.unmount());
      container.remove();
    }
  }
);

it('replaces stale focus with the question from the owning chat', () => {
  const { container, root } = renderContent({
    ...baseWorkspace,
    kanbanColumn: 'WAITING',
    pendingRequestType: 'user_question',
    isWorking: true,
    conversationSummary: {
      title: 'Release',
      branch: 'release',
      summary: 'Old activity',
      sidebarSummary: 'Preparing release',
      generatedAt: '2026-11-01T00:00:00Z',
      sourceSessionId: 'a',
      sourceMessageId: 'm',
    },
    statusReason: {
      code: 'NEEDS_ANSWER',
      label: 'Needs your answer',
      tone: 'attention',
      needsUser: true,
    },
    sessionSummaries: [
      {
        sessionId: 'b',
        name: null,
        workflow: null,
        model: null,
        persistedStatus: 'RUNNING',
        runtimePhase: 'running',
        processState: 'alive',
        activity: 'WORKING',
        updatedAt: '2026-11-01T00:00:00Z',
        lastExit: null,
        pendingRequestType: 'user_question',
        pendingTarget: {
          requestId: 'q',
          delivery: 'async',
          timestamp: '2026-11-01T00:00:00Z',
          preview: 'Ship today?',
        },
      },
    ],
  });
  expect(container.textContent).toBe('WorkspaceShip today?');
  expect(container.querySelector('[data-status-tone="attention"]')).toBeTruthy();
  expect(container.querySelector('[data-status-tone="working"]')).toBeTruthy();
  actFlushSync(() => root.unmount());
});
