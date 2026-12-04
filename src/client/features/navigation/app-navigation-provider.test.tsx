import {
  act,
  createElement,
  memo,
  type ReactNode,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SELECTED_PROJECT_KEY } from '@/client/lib/project-selection';
import { trpc } from '@/client/lib/trpc';
// @vitest-environment jsdom
import AdminDashboardPage from '@/client/routes/admin-page';
import ProjectSettingsRedirect from '@/client/routes/projects/settings';

vi.mock('@/client/features/settings/settings-page-layout', () => ({
  SettingsPageLayout: ({ children }: { children: import('react').ReactNode }) => children,
}));
vi.mock('@/client/features/settings/project-settings-section', () => ({
  ProjectSettingsSection: ({ project }: { project: { slug: string } }) =>
    createElement('section', { 'data-project': project.slug }),
}));

const mocks = vi.hoisted(() => ({
  listForProject: vi.fn(() => ({ data: { workspaces: [] as unknown[], reviewCount: 0 } })),
  mutate: vi.fn(),
  getBySlug: vi.fn(),
  reviewQuery: vi.fn(),
  resetReviews: vi.fn(),
  projectListQuery: vi.fn(),
  refetchProjectList: vi.fn(async () => ({ data: [] })),
  needsAttention: () => false,
  // React Query keeps one data reference until the data changes.
  projects: [
    {
      id: 'alpha-id',
      slug: 'alpha',
      name: 'Alpha',
      issueProvider: 'GITHUB',
      githubOwner: 'o',
      githubRepo: 'alpha',
    },
    {
      id: 'new-id',
      slug: 'new',
      name: 'New',
      issueProvider: 'GITHUB',
      githubOwner: 'o',
      githubRepo: 'new',
    },
  ],
}));
const mutation = { mutate: mocks.mutate };
vi.mock('@/client/hooks/use-project-workspace-query', () => {
  return {
    useProjectWorkspaceQuery: (projectId: string | undefined) =>
      trpc.workspace.listForProject.useQuery(
        { projectId: projectId ?? '' },
        { enabled: Boolean(projectId), staleTime: Infinity, refetchOnWindowFocus: false }
      ),
  };
});

vi.mock('@/client/lib/trpc', () => ({
  trpc: {
    useUtils: () => ({ prReview: { listReviewRequests: { reset: mocks.resetReviews } } }),
    prReview: { listReviewRequests: { useQuery: mocks.reviewQuery } },
    periodicTask: {
      navigationSummary: {
        useQuery: () => ({ data: undefined, isSuccess: false, isFetching: false }),
      },
    },
    automation: {
      navigationSummary: {
        useQuery: () => ({ data: undefined, isSuccess: false, isFetching: false }),
      },
    },
    project: {
      getBySlug: { useQuery: mocks.getBySlug },
      list: {
        useQuery: (input: unknown, options?: unknown) => {
          mocks.projectListQuery(input, options);
          return { refetch: mocks.refetchProjectList, error: null, data: mocks.projects };
        },
      },
    },
    workspace: {
      unreadMailCounts: { useQuery: () => ({ data: undefined }) },
      listForProject: { useQuery: mocks.listForProject },
      syncAllPRStatuses: { useMutation: () => mutation },
    },
  },
}));
vi.mock('@/client/hooks/use-project-snapshot-sync', () => ({ useProjectSnapshotSync: vi.fn() }));
vi.mock('./use-workspace-attention', () => ({
  // The real hook keeps its callback until the attention set changes.
  useWorkspaceAttention: () => mocks.needsAttention,
}));

import { AppNavigationProvider } from './app-navigation-provider';
import {
  useNavigationProjects,
  useNavigationSummary,
  useNavigationWorkspaces,
} from './navigation-context';

function NavigationProbe({
  selected,
}: {
  selected: { selectedProjectSlug?: string; selectedProjectId?: string; reviewCount?: number };
}) {
  const { selectedProjectSlug, selectedProjectId } = useNavigationProjects();
  selected.selectedProjectSlug = selectedProjectSlug;
  selected.selectedProjectId = selectedProjectId;
  selected.reviewCount = useNavigationSummary().reviewCount;
  return null;
}

function NavigationHarness({
  selected,
  children,
}: {
  selected: Parameters<typeof NavigationProbe>[0]['selected'];
  children?: ReactNode;
}) {
  return (
    <AppNavigationProvider>
      <NavigationProbe selected={selected} />
      {children}
    </AppNavigationProvider>
  );
}

beforeEach(() => {
  mocks.refetchProjectList.mockClear();
  mocks.reviewQuery.mockReset().mockReturnValue({
    data: {
      prs: [
        { repository: { nameWithOwner: 'O/NEW' }, reviewDecision: 'REVIEW_REQUIRED' },
        { repository: { nameWithOwner: 'o/new' }, reviewDecision: 'APPROVED' },
        { repository: { nameWithOwner: 'foreign/new' }, reviewDecision: 'REVIEW_REQUIRED' },
      ],
    },
  });
  mocks.getBySlug.mockReset().mockImplementation(({ slug }: { slug: string }) => ({
    data: {
      id: `${slug}-id`,
      slug,
      name: slug,
      githubOwner: 'o',
      githubRepo: slug,
    },
  }));
  mocks.listForProject.mockReturnValue({ data: { workspaces: [], reviewCount: 99 } });
});

describe('project route selection', () => {
  it.each([true, false])(
    'preserves global selection when opening project settings (direct=%s)',
    async (direct) => {
      localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
      window.history.replaceState(
        {},
        '',
        direct ? '/projects/new/settings' : '/projects/alpha/workspaces'
      );
      const container = document.createElement('div');
      const root = createRoot(container);
      const selected: { selectedProjectSlug?: string; selectedProjectId?: string } = {};
      try {
        flushSync(() =>
          root.render(
            createElement(
              MemoryRouter,
              {
                initialEntries: [direct ? '/projects/new/settings' : '/projects/alpha/workspaces'],
              },
              createElement(NavigationHarness, { selected }),
              createElement(Link, { to: '/projects/new/settings' }, 'Project settings')
            )
          )
        );
        if (!direct) {
          await act(async () => container.querySelector<HTMLAnchorElement>('a')?.click());
        }
        expect(selected.selectedProjectSlug).toBe('alpha');
        expect(selected.selectedProjectId).toBe('alpha-id');
        expect(localStorage.getItem(SELECTED_PROJECT_KEY)).toBe('alpha');
      } finally {
        flushSync(() => root.unmount());
        localStorage.clear();
        window.history.replaceState({}, '', '/');
      }
    }
  );

  it('preserves the persisted global selection through a legacy redirect and inline editors', async () => {
    localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
    window.history.replaceState({}, '', '/projects/new/settings');
    const container = document.createElement('div');
    const root = createRoot(container);
    const selected: { selectedProjectSlug?: string; selectedProjectId?: string } = {};
    try {
      await act(() =>
        root.render(
          <MemoryRouter initialEntries={['/projects/new/settings']}>
            <NavigationHarness selected={selected} />
            <Routes>
              <Route path="/projects/:slug/settings" element={<ProjectSettingsRedirect />} />
              <Route path="/admin/:section" element={<AdminDashboardPage />} />
            </Routes>
          </MemoryRouter>
        )
      );
      expect(container.querySelector('[data-project]')?.getAttribute('data-project')).toBe('new');
      expect(selected.selectedProjectSlug).toBe('alpha');
      expect(selected.selectedProjectId).toBe('alpha-id');
      expect(localStorage.getItem(SELECTED_PROJECT_KEY)).toBe('alpha');
    } finally {
      await act(() => root.unmount());
      localStorage.clear();
      window.history.replaceState({}, '', '/');
    }
  });

  it.each(['', 'missing', 'alpha'])(
    'resolves the global fallback independently of scoped settings with stored=%s',
    async (stored) => {
      localStorage.clear();
      if (stored) {
        localStorage.setItem(SELECTED_PROJECT_KEY, stored);
      }
      window.history.replaceState({}, '', '/projects/new/settings');
      const root = createRoot(document.createElement('div'));
      const selected: { selectedProjectSlug?: string; selectedProjectId?: string } = {};
      try {
        await act(async () =>
          root.render(
            createElement(
              MemoryRouter,
              { initialEntries: ['/projects/new/settings'] },
              createElement(NavigationHarness, { selected })
            )
          )
        );
        expect(selected.selectedProjectSlug).toBe('alpha');
        expect(selected.selectedProjectId).toBe('alpha-id');
        expect(localStorage.getItem(SELECTED_PROJECT_KEY)).toBe('alpha');
      } finally {
        flushSync(() => root.unmount());
        localStorage.clear();
        window.history.replaceState({}, '', '/');
      }
    }
  );

  it('selects and persists the URL project instead of the stored or first project', () => {
    localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
    window.history.replaceState({}, '', '/projects/new/workspaces');
    const container = document.createElement('div');
    const root = createRoot(container);
    const selected: {
      selectedProjectSlug?: string;
      selectedProjectId?: string;
      reviewCount?: number;
    } = {};
    try {
      flushSync(() =>
        root.render(
          createElement(
            MemoryRouter,
            {
              initialEntries: ['/projects/new/workspaces'],
            },
            createElement(NavigationHarness, { selected })
          )
        )
      );
      expect(selected.reviewCount).toBe(1);
      expect(mocks.reviewQuery).toHaveBeenLastCalledWith(
        { projectId: 'new-id' },
        expect.objectContaining({ enabled: true, staleTime: 120_000, refetchInterval: 120_000 })
      );
      expect(selected.selectedProjectSlug).toBe('new');
      expect(selected.selectedProjectId).toBe('new-id');
      expect(localStorage.getItem(SELECTED_PROJECT_KEY)).toBe('new');
      expect(mocks.listForProject).toHaveBeenLastCalledWith(
        { projectId: 'new-id' },
        expect.objectContaining({ enabled: true })
      );
      // The app-load sweep is automatic, so it must not force GitHub refreshes.
      expect(mocks.mutate).toHaveBeenLastCalledWith({ projectId: 'new-id', force: false });
    } finally {
      flushSync(() => root.unmount());
      localStorage.clear();
      window.history.replaceState({}, '', '/');
    }
  });
});

it.each([
  [
    'archived',
    { id: 'archived-id', slug: 'archived', githubOwner: 'o', githubRepo: 'new' },
    true,
    1,
  ],
  ['local', { id: 'local-id', slug: 'local', githubOwner: null, githubRepo: null }, false, 0],
  ['pending', undefined, false, 0],
])(
  'scopes URL %s before saved selection and without an active project match',
  (slug, project, enabled, count) => {
    localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
    window.history.replaceState({}, '', '/');
    mocks.getBySlug.mockReturnValue({ data: project });
    const root = createRoot(document.createElement('div'));
    const selected: { reviewCount?: number } = {};
    try {
      flushSync(() =>
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: [`/projects/${slug}/reviews`] },
            createElement(NavigationHarness, { selected })
          )
        )
      );
      expect(selected.reviewCount).toBe(count);
      expect(mocks.reviewQuery).toHaveBeenCalledWith(
        { projectId: project?.id ?? '' },
        expect.objectContaining({ enabled })
      );
      expect(
        mocks.reviewQuery.mock.calls.some(
          ([input, options]) => input.projectId === 'alpha-id' && options.enabled
        )
      ).toBe(false);
    } finally {
      flushSync(() => root.unmount());
      localStorage.clear();
    }
  }
);

it('refreshes project review cache when repository metadata changes on the same project', () => {
  mocks.resetReviews.mockClear();
  window.history.replaceState({}, '', '/');
  const root = createRoot(document.createElement('div'));
  const selected: { reviewCount?: number } = {};
  const tree = () =>
    createElement(
      MemoryRouter,
      { initialEntries: ['/projects/new/reviews'] },
      createElement(NavigationHarness, { selected })
    );
  try {
    flushSync(() => root.render(tree()));
    expect(selected.reviewCount).toBe(1);
    mocks.getBySlug.mockReturnValue({
      data: { id: 'new-id', slug: 'new', githubOwner: 'changed', githubRepo: 'new' },
    });
    flushSync(() => root.render(tree()));
    expect(selected.reviewCount).toBe(0);
    expect(mocks.resetReviews).toHaveBeenCalledWith({ projectId: 'new-id' });
  } finally {
    flushSync(() => root.unmount());
  }
});

it('does not treat initial project metadata without an ID as a previous scope', () => {
  mocks.resetReviews.mockClear();
  mocks.getBySlug.mockReturnValue({ data: { success: true } });
  window.history.replaceState({}, '', '/');
  localStorage.clear();
  const onUncaughtError = vi.fn();
  const root = createRoot(document.createElement('div'), { onUncaughtError });
  const selected: { reviewCount?: number } = {};
  try {
    flushSync(() =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/projects/archived-owner/agents/requested-agent'] },
          createElement(NavigationHarness, { selected })
        )
      )
    );
    expect(onUncaughtError).not.toHaveBeenCalled();
    expect(selected.reviewCount).toBe(0);
    expect(mocks.resetReviews).not.toHaveBeenCalled();
    expect(mocks.reviewQuery).toHaveBeenLastCalledWith(
      { projectId: '' },
      expect.objectContaining({ enabled: false })
    );
  } finally {
    flushSync(() => root.unmount());
    localStorage.clear();
  }
});

it('reads the project list through one query', () => {
  mocks.projectListQuery.mockClear();
  const root = createRoot(document.createElement('div'));
  try {
    flushSync(() =>
      root.render(
        <MemoryRouter>
          <NavigationHarness selected={{}} />
        </MemoryRouter>
      )
    );
    const inputs = new Set(
      mocks.projectListQuery.mock.calls.map(([input]) => JSON.stringify(input))
    );
    expect(inputs).toEqual(new Set([JSON.stringify({ isArchived: false })]));
  } finally {
    flushSync(() => root.unmount());
    localStorage.clear();
  }
});

const shown: string[] = [];
function ShownProbe() {
  const { selectedProjectSlug } = useNavigationProjects();
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    shown.push(`${pathname} ${selectedProjectSlug}`);
  });
  return null;
}

it('selects the URL project in the same render that shows the new URL', async () => {
  localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
  shown.length = 0;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <MemoryRouter initialEntries={['/projects/alpha/workspaces']}>
          <NavigationHarness selected={{}}>
            <ShownProbe />
            <Link to="/projects/new/workspaces">New</Link>
          </NavigationHarness>
        </MemoryRouter>
      )
    );
    await act(async () => container.querySelector('a')?.click());
    expect(shown[0]).toBe('/projects/alpha/workspaces alpha');
    expect(shown.at(-1)).toBe('/projects/new/workspaces new');
    expect(shown).not.toContain('/projects/new/workspaces alpha');
    expect(localStorage.getItem(SELECTED_PROJECT_KEY)).toBe('new');
  } finally {
    await act(() => root.unmount());
    localStorage.clear();
  }
});

const renders = { projects: 0, summary: 0, workspaces: 0 };
const ProjectsConsumer = memo(function ProjectsConsumer() {
  renders.projects += 1;
  useNavigationProjects();
  return null;
});
const SummaryConsumer = memo(function SummaryConsumer() {
  renders.summary += 1;
  useNavigationSummary();
  return null;
});
const WorkspacesConsumer = memo(function WorkspacesConsumer() {
  renders.workspaces += 1;
  useNavigationWorkspaces();
  return null;
});
let rerenderHost: () => void = () => undefined;
function SubscriptionHost() {
  const [, setRenderCount] = useState(0);
  rerenderHost = () => setRenderCount((count) => count + 1);
  return (
    <AppNavigationProvider>
      <ProjectsConsumer />
      <SummaryConsumer />
      <WorkspacesConsumer />
    </AppNavigationProvider>
  );
}
// A snapshot replaces the cached list, as the cache reconciler does.
const store = {
  workspaces: [] as Array<{ id: string; name: string; kanbanColumn: string }>,
  listeners: new Set<() => void>(),
};
function publish(workspaces: typeof store.workspaces) {
  store.workspaces = workspaces;
  for (const listener of store.listeners) {
    listener();
  }
}
function subscribe(listener: () => void) {
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}
function useStoredWorkspaces() {
  const workspaces = useSyncExternalStore(subscribe, () => store.workspaces);
  return { data: { workspaces, reviewCount: 0 } };
}

describe('context subscriptions', () => {
  async function renderHost() {
    localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
    mocks.listForProject.mockImplementation(useStoredWorkspaces);
    publish([{ id: 'w1', name: 'One', kanbanColumn: 'WORKING' }]);
    const root = createRoot(document.createElement('div'));
    await act(() =>
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <SubscriptionHost />
        </MemoryRouter>
      )
    );
    Object.assign(renders, { projects: 0, summary: 0, workspaces: 0 });
    return async () => {
      await act(() => root.unmount());
      localStorage.clear();
      mocks.listForProject.mockReset();
    };
  }

  it('keeps every value when the layout re-renders without new navigation data', async () => {
    const dispose = await renderHost();
    try {
      await act(() => rerenderHost());
      await act(() => rerenderHost());
      expect(renders).toEqual({ projects: 0, summary: 0, workspaces: 0 });
    } finally {
      await dispose();
    }
  });

  it('re-renders only workspace consumers for a snapshot that leaves the counts alone', async () => {
    const dispose = await renderHost();
    try {
      await act(() => publish([{ id: 'w1', name: 'Renamed', kanbanColumn: 'WORKING' }]));
      expect(renders).toEqual({ projects: 0, summary: 0, workspaces: 1 });
      await act(() =>
        publish([
          { id: 'w1', name: 'Renamed', kanbanColumn: 'WORKING' },
          { id: 'w2', name: 'Two', kanbanColumn: 'WAITING' },
        ])
      );
      expect(renders).toEqual({ projects: 0, summary: 1, workspaces: 2 });
    } finally {
      await dispose();
    }
  });
});
