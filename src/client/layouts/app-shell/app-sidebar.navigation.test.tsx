// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { AppSidebar } from './app-sidebar';

vi.mock('@/client/features/project-issues/use-project-issues', () => ({
  useProjectIssues: () => ({ issues: [] }),
}));
const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-mobile', () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => viewport.isMobile,
}));
vi.mock('./theme-toggle', () => ({ ThemeToggle: () => null }));
const navData: AppNavigationData = {
  projects: [],
  projectsError: null,
  refetchProjects: vi.fn(),
  selectedProjectSlug: 'stale',
  selectProjectSlug: vi.fn(),
  selectedProjectId: 'stale-id',
  issueProvider: 'GITHUB',
  serverWorkspaces: [],
  reviewCount: 3,
  agentsSummary: undefined,
  currentWorkspaceId: undefined,
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  viewport.isMobile = false;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});
async function render(path: string, data = navData) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <SidebarProvider>
          <AppNavigationDataProvider value={data}>
            <AppSidebar />
          </AppNavigationDataProvider>
        </SidebarProvider>
      </MemoryRouter>
    )
  );
  return { container, dispose: () => act(() => root.unmount()) };
}
it.each([
  ['/projects/alpha/agents', 'agents'],
  ['/projects/alpha/agents/review', 'agents'],
  ['/projects/alpha/reviews', 'reviews'],
  ['/projects/alpha/workspaces', 'board'],
  ['/projects/alpha/workspaces/', 'board'],
  // Workspace detail lives under the board URL, but the workspace row owns the
  // active state there, so Board must not also read as the current page.
  ['/projects/alpha/workspaces/workspace', null],
])(
  'keeps project-scoped Board, Automations and Reviews above global Settings for %s',
  async (path, active) => {
    const view = await render(path);
    try {
      const board = view.container.querySelector('a[href="/projects/alpha/workspaces"]');
      const agents = view.container.querySelector('a[href="/projects/alpha/agents"]');
      const reviews = view.container.querySelector('a[href="/projects/alpha/reviews"]');
      expect(board?.getAttribute('data-active')).toBe(active === 'board' ? 'true' : 'false');
      expect(agents?.getAttribute('data-active')).toBe(active === 'agents' ? 'true' : 'false');
      expect(reviews?.getAttribute('data-active')).toBe(active === 'reviews' ? 'true' : 'false');
      expect(
        [...view.container.querySelectorAll('[data-sidebar="footer"] a[aria-current="page"]')].map(
          (link) => link.getAttribute('href')
        )
      ).toEqual(
        active === 'board'
          ? ['/projects/alpha/workspaces']
          : active
            ? [`/projects/alpha/${active}`]
            : []
      );
      expect(reviews?.textContent).toBe('Reviews3');
      expect(
        [...view.container.querySelectorAll('[data-sidebar="footer"] a')].map(
          (link) => link.textContent
        )
      ).toEqual(['Board', 'Automations', 'Reviews3', 'Settings']);
      expect(view.container.querySelector('a[href="/projects/stale/agents"]')).toBeNull();
    } finally {
      await view.dispose();
    }
  }
);
it('shows working and waiting board counts by column, excluding completed workspaces', async () => {
  const serverWorkspaces = (['WORKING', 'WAITING', 'WAITING', 'DONE'] as const).map(
    (kanbanColumn, index) => ({
      ...createOptimisticWorkspaceSummary({
        id: `workspace-${index}`,
        projectId: 'stale-id',
        name: `Workspace ${index}`,
        ratchetEnabled: true,
      }),
      kanbanColumn,
      isWorking: kanbanColumn !== 'WORKING',
    })
  );
  const view = await render('/admin', { ...navData, serverWorkspaces });
  try {
    const board = view.container.querySelector('a[href="/projects/stale/workspaces"]');
    expect(
      [...board!.querySelectorAll('[data-variant]')].map((chip) => [
        chip.getAttribute('data-variant'),
        chip.textContent,
      ])
    ).toEqual([
      ['warning', '2'],
      ['secondary', '1'],
    ]);
    expect(document.getElementById(board!.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Needs attention 2 Working 1'
    );
  } finally {
    await view.dispose();
  }
});
it('marks Waiting in the sidebar and Board link while a workspace needs an answer', async () => {
  const serverWorkspaces = (['WAITING', 'WAITING'] as const).map((kanbanColumn, index) => ({
    ...createOptimisticWorkspaceSummary({
      id: `workspace-${index}`,
      projectId: 'stale-id',
      name: `Workspace ${index}`,
      ratchetEnabled: true,
    }),
    kanbanColumn,
    pendingRequestType: index === 0 ? ('user_question' as const) : null,
  }));
  const view = await render('/admin', { ...navData, serverWorkspaces });
  try {
    const waitingLabel = [...view.container.querySelectorAll('[data-sidebar="group-label"]')].find(
      (label) => label.textContent === 'Needs attention'
    );
    expect(
      waitingLabel
        ?.querySelector('[data-slot="pending-request-indicator"]')
        ?.getAttribute('aria-label')
    ).toBe('Waiting for your answer to a question');
    const board = view.container.querySelector('a[href="/projects/stale/workspaces"]');
    expect(
      board?.querySelector('[data-variant="attention"] svg[data-status-tone="attention"]')
    ).not.toBeNull();
    expect(document.getElementById(board!.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Needs attention 2 Working 0 Needs answer'
    );
  } finally {
    await view.dispose();
  }
});
it('leaves Waiting unmarked when no workspace needs the user', async () => {
  const serverWorkspaces = [
    {
      ...createOptimisticWorkspaceSummary({
        id: 'workspace-0',
        projectId: 'stale-id',
        name: 'Workspace 0',
        ratchetEnabled: true,
      }),
      kanbanColumn: 'WAITING' as const,
    },
  ];
  const view = await render('/admin', { ...navData, serverWorkspaces });
  try {
    expect(view.container.querySelector('[data-slot="pending-request-indicator"]')).toBeNull();
    expect(view.container.querySelector('svg[data-status-tone="attention"]')).toBeNull();
  } finally {
    await view.dispose();
  }
});
it.each([
  ['/admin', { ...navData, serverWorkspaces: undefined }],
  ['/projects/other/settings', navData],
])('hides unknown or differently scoped board counts on %s', async (path, data) => {
  const view = await render(path, data);
  try {
    const board = view.container.querySelector('a[aria-label="Board"]');
    expect(board?.textContent).toBe('Board');
    expect(board?.hasAttribute('aria-describedby')).toBe(false);
  } finally {
    await view.dispose();
  }
});
it('shows zero board counts when the project has no workspaces', async () => {
  const view = await render('/admin');
  try {
    const board = view.container.querySelector('a[href="/projects/stale/workspaces"]');
    expect([...board!.querySelectorAll('[data-variant]')].map((chip) => chip.textContent)).toEqual([
      '0',
      '0',
    ]);
  } finally {
    await view.dispose();
  }
});
it('uses the selected project outside project routes', async () => {
  const view = await render('/admin');
  try {
    expect(view.container.querySelector('a[href="/projects/stale/agents"]')).not.toBeNull();
    expect(view.container.querySelector('a[href="/projects/stale/workspaces"]')).not.toBeNull();
    expect(view.container.querySelector('a[href="/admin"]')?.getAttribute('data-active')).toBe(
      'true'
    );
  } finally {
    await view.dispose();
  }
});
it('keeps an archived URL owner authoritative without active projects', async () => {
  const view = await render('/projects/archived/agents', {
    ...navData,
    selectedProjectId: undefined,
    selectedProjectSlug: '',
  });
  try {
    expect(
      view.container
        .querySelector('a[href="/projects/archived/agents"]')
        ?.getAttribute('data-active')
    ).toBe('true');
  } finally {
    await view.dispose();
  }
});
it('disables project section navigation when no project is available', async () => {
  const view = await render('/admin', {
    ...navData,
    selectedProjectId: undefined,
    selectedProjectSlug: '',
  });
  try {
    expect(view.container.querySelector('a[href="/agents"]')).toBeNull();
    expect(view.container.querySelector('a[href="/reviews"]')).toBeNull();
    expect(view.container.querySelector('a[href$="/workspaces"]')).toBeNull();
    const disabled = [
      ...view.container.querySelectorAll<HTMLButtonElement>('button[disabled]'),
    ].map((button) => button.textContent);
    expect(disabled).toContain('Board');
    expect(disabled).toContain('Automations');
    expect(disabled).toContain('Reviews');
  } finally {
    await view.dispose();
  }
});
function OpenMobileSidebar() {
  const { setOpenMobile } = useSidebar();
  useEffect(() => setOpenMobile(true), [setOpenMobile]);
  return null;
}
function CurrentPath() {
  const { pathname, search } = useLocation();
  return (
    <output>
      {pathname}
      {search}
    </output>
  );
}
it('offers Board in the mobile sheet and closes the sheet after navigating to it', async () => {
  viewport.isMobile = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <MemoryRouter initialEntries={['/projects/alpha/workspaces/workspace']}>
        <SidebarProvider>
          <OpenMobileSidebar />
          <CurrentPath />
          <AppNavigationDataProvider value={{ ...navData, selectedProjectSlug: 'alpha' }}>
            <AppSidebar />
          </AppNavigationDataProvider>
        </SidebarProvider>
      </MemoryRouter>
    )
  );
  try {
    const board = document.body.querySelector<HTMLAnchorElement>(
      '[role="dialog"] a[href="/projects/alpha/workspaces"]'
    );
    expect(board?.getAttribute('aria-label')).toBe('Board');
    expect([...board!.querySelectorAll('[data-variant]')].map((chip) => chip.textContent)).toEqual([
      '0',
      '0',
    ]);
    expect(board?.getAttribute('aria-current')).toBeNull();
    await act(() => board!.click());
    expect(container.querySelector('output')?.textContent).toBe('/projects/alpha/workspaces');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
  }
});
it('opens a workspace from its row link, with the issue and PR links beside it rather than inside', async () => {
  const workspace = unsafeCoerce<NonNullable<AppNavigationData['serverWorkspaces']>[number]>({
    ...createOptimisticWorkspaceSummary({
      id: 'workspace-1',
      projectId: 'stale-id',
      name: 'Login fix',
      ratchetEnabled: true,
    }),
    kanbanColumn: 'WAITING',
    isWorking: false,
    branchName: 'login-fix',
    // A scalar-only PR renders a plain link rather than the PR menu.
    prs: undefined,
    selectedPr: undefined,
    prUrl: 'https://github.com/example/repo/pull/42',
    prNumber: 42,
    prState: 'OPEN',
    githubIssueNumber: 1905,
    githubIssueUrl: 'https://github.com/example/repo/issues/1905',
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <MemoryRouter initialEntries={['/projects/stale/workspaces']}>
        <SidebarProvider>
          <CurrentPath />
          <AppNavigationDataProvider value={{ ...navData, serverWorkspaces: [workspace] }}>
            <AppSidebar />
          </AppNavigationDataProvider>
        </SidebarProvider>
      </MemoryRouter>
    )
  );
  try {
    const row = container.querySelector<HTMLAnchorElement>(
      'a[href="/projects/stale/workspaces/workspace-1"]'
    );
    expect(row?.textContent).toBe('Login fix');
    expect(row?.closest('[data-sidebar="menu-button"]')?.tagName).toBe('DIV');
    const issue = container.querySelector('a[aria-label="Open issue #1905"]');
    const pr = container.querySelector('a[aria-label^="Open pull request #42"]');
    expect(issue?.getAttribute('href')).toBe('https://github.com/example/repo/issues/1905');
    expect(pr?.getAttribute('href')).toBe('https://github.com/example/repo/pull/42');
    expect([issue, pr].map((link) => link?.getAttribute('target'))).toEqual(['_blank', '_blank']);
    // No link or button in the sidebar is nested inside another.
    expect(
      [...container.querySelectorAll('a, button')].filter(
        (control) => control.parentElement?.closest('a, button') !== null
      )
    ).toEqual([]);

    row!.focus();
    expect(document.activeElement).toBe(row);
    await act(() => row!.click());
    expect(container.querySelector('output')?.textContent).toBe(
      '/projects/stale/workspaces/workspace-1'
    );
  } finally {
    await act(() => root.unmount());
  }
});
it('marks the current workspace row as the current page', async () => {
  const workspace = {
    ...createOptimisticWorkspaceSummary({
      id: 'workspace-1',
      projectId: 'stale-id',
      name: 'Login fix',
      ratchetEnabled: true,
    }),
    kanbanColumn: 'WAITING' as const,
    isWorking: false,
  };
  const view = await render('/projects/stale/workspaces/workspace-1', {
    ...navData,
    serverWorkspaces: [workspace],
    currentWorkspaceId: 'workspace-1',
  });
  try {
    const row = view.container.querySelector('a[href="/projects/stale/workspaces/workspace-1"]');
    expect(row?.getAttribute('aria-current')).toBe('page');
    expect(row?.closest('[data-sidebar="menu-button"]')?.getAttribute('data-active')).toBe('true');
  } finally {
    await view.dispose();
  }
});

it('closes the mobile drawer on a same-workspace request and stays on that chat when the request clears', async () => {
  viewport.isMobile = true;
  const workspace = {
    ...createOptimisticWorkspaceSummary({
      id: 'ws',
      projectId: 'stale-id',
      name: 'Review',
      ratchetEnabled: true,
    }),
    kanbanColumn: 'WAITING' as const,
    pendingRequestType: 'user_question' as const,
    sessionSummaries: [
      {
        sessionId: 'owning-chat',
        name: null,
        workflow: null,
        model: null,
        persistedStatus: 'RUNNING' as const,
        runtimePhase: 'running' as const,
        processState: 'alive' as const,
        activity: 'WORKING' as const,
        updatedAt: '2026-02-01T00:01:00Z',
        lastExit: null,
        pendingRequestType: 'user_question' as const,
        pendingTarget: {
          timestamp: '2026-02-01T00:00:00Z',
          delivery: 'async' as const,
          requestId: 'pending',
          preview: 'Ready?',
        },
      },
    ],
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const path = '/projects/stale/workspaces/ws';
  const update = (serverWorkspaces: AppNavigationData['serverWorkspaces']) =>
    act(() =>
      root.render(
        <MemoryRouter initialEntries={[`${path}?session=other`]}>
          <SidebarProvider>
            <OpenMobileSidebar />
            <CurrentPath />
            <AppNavigationDataProvider
              value={{ ...navData, currentWorkspaceId: 'ws', serverWorkspaces }}
            >
              <AppSidebar />
            </AppNavigationDataProvider>
          </SidebarProvider>
        </MemoryRouter>
      )
    );
  try {
    await update([workspace]);
    const link = document.body.querySelector<HTMLAnchorElement>(
      '[role="dialog"] a[aria-current="page"]'
    );
    const target = `${path}?session=owning-chat&request=pending`;
    expect(link?.getAttribute('href')).toBe(target);
    await act(() => link?.click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('output')?.textContent).toBe(target);
    await update([
      { ...workspace, kanbanColumn: 'WORKING', pendingRequestType: null, sessionSummaries: [] },
    ]);
    expect(container.querySelector('output')?.textContent).toBe(target);
  } finally {
    await act(() => root.unmount());
  }
});
