// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSelectorDropdown } from '@/client/components/project-selector';
import { stubRadixLayout } from '@/client/testing/user-settings-queries.test-harness';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useProjectHeaderNavigation } from './use-project-header-navigation';

const selectProjectSlug = vi.hoisted(() => vi.fn());
const navState = vi.hoisted(() => ({
  boardCounts: undefined as { working: number; waiting: number } | undefined,
  projects: [{ id: 'alpha', slug: 'alpha', name: 'Alpha' }],
  refetchProjects: vi.fn(async () => undefined),
}));
const menuCounts = vi.hoisted(() => ({
  data: undefined as
    | Array<{ id: string; boardCounts: { working: number; waiting: number } }>
    | undefined,
  error: null as Error | null,
  refetch: vi.fn<() => Promise<unknown>>(),
  input: [] as unknown[],
}));
vi.mock('./navigation-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./navigation-context')>()),
  useNavigationProjects: () => ({
    projects: navState.projects,
    projectsError: null,
    selectedProjectSlug: 'alpha',
  }),
  useNavigationActions: () => ({ selectProjectSlug, refetchProjects: navState.refetchProjects }),
  useNavigationSummary: () => ({ boardCounts: navState.boardCounts }),
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    project: {
      list: {
        useQuery: (...args: unknown[]) => {
          menuCounts.input = args;
          return { data: menuCounts.data, error: menuCounts.error, refetch: menuCounts.refetch };
        },
      },
    },
  },
}));

function HeaderSwitch() {
  const { handleProjectChange, handleCurrentProjectSelect } = useProjectHeaderNavigation();
  const location = useLocation();
  return (
    <>
      <button onClick={() => handleProjectChange('beta')}>Beta</button>
      <button onClick={handleCurrentProjectSelect}>Current</button>
      <button onClick={() => handleProjectChange('__create__')}>Create</button>
      <button onClick={() => handleProjectChange('__manage__')}>Manage</button>
      <output>
        {location.pathname}
        {location.search}
      </output>
    </>
  );
}

beforeEach(() => {
  // Tooltips reopen when focus returns to their trigger after a menu closes.
  stubRadixLayout();
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
describe('explicit header project navigation', () => {
  it.each([
    [
      '/projects/alpha/agents/task-1?kind=event&agent=old',
      'Beta',
      '/projects/beta/agents?kind=event',
      'beta',
    ],
    ['/projects/alpha/agents?kind=event', 'Beta', '/projects/beta/agents?kind=event', 'beta'],
    ['/projects/alpha/reviews?kind=event', 'Beta', '/projects/beta/reviews', 'beta'],
    ['/projects/alpha/agents/task-1?agent=old', 'Beta', '/projects/beta/agents', 'beta'],
    ['/projects/alpha/agents', 'Beta', '/projects/beta/agents', 'beta'],
    ['/projects/alpha/agents/task-1', 'Current', '/projects/alpha/workspaces', 'alpha'],
    ['/projects/alpha/workspaces/workspace-1', 'Beta', '/projects/beta/workspaces', 'beta'],
    ['/projects/alpha/reviews?repo=old&pr=12', 'Beta', '/projects/beta/reviews', 'beta'],
    ['/projects/alpha/workspaces', 'Beta', '/projects/beta/workspaces', 'beta'],
    ['/projects/archived/agents/task', 'Current', '/projects/archived/workspaces', 'archived'],
    ['/projects/alpha/agents', 'Create', '/projects/new', ''],
    ['/projects/alpha/reviews', 'Manage', '/projects', ''],
  ])('switches from %s using %s', async (from, button, destination, slug) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(() =>
      root.render(
        createElement(MemoryRouter, { initialEntries: [from] }, createElement(HeaderSwitch))
      )
    );
    await act(() =>
      [...container.querySelectorAll('button')]
        .find((entry) => entry.textContent === button)
        ?.click()
    );
    expect(container.querySelector('output')?.textContent).toBe(destination);
    if (slug) {
      expect(selectProjectSlug).toHaveBeenCalledWith(slug);
    } else {
      expect(selectProjectSlug).not.toHaveBeenCalled();
    }
    await act(() => root.unmount());
  });
});

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
function HeaderMenuSwitch() {
  const navigation = useProjectHeaderNavigation();
  const location = useLocation();
  return (
    <TooltipProvider>
      <ProjectSelectorDropdown
        selectedProjectSlug="alpha"
        onProjectChange={navigation.handleProjectChange}
        onCurrentProjectSelect={navigation.handleCurrentProjectSelect}
        projects={[
          { id: 'a', slug: 'alpha', name: 'Alpha' },
          { id: 'b', slug: 'beta', name: 'Beta' },
        ]}
      />
      <output>
        {location.pathname}
        {location.search}
      </output>
    </TooltipProvider>
  );
}
it.each(['primary', 'modified'])(
  'preserves the event-agent section through %s menu activation',
  async (activation) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const from = '/projects/alpha/agents/event-1?kind=event&agent=old';
    try {
      await act(() =>
        root.render(
          <MemoryRouter initialEntries={[from]}>
            <HeaderMenuSwitch />
          </MemoryRouter>
        )
      );
      await act(() =>
        container
          .querySelector('[aria-label^="Open project menu"]')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
          )
      );
      const link = document.querySelector<HTMLAnchorElement>(
        '[role="menuitem"][href^="/projects/beta/"]'
      );
      expect(link).not.toBeNull();
      expect(link?.getAttribute('href')).toBe('/projects/beta/agents?kind=event');
      if (activation === 'modified') {
        let nativeNavigationAvailable = false;
        document.addEventListener(
          'click',
          (event) => {
            nativeNavigationAvailable = !event.defaultPrevented;
            event.preventDefault();
          },
          { once: true }
        );
        await act(() =>
          link?.dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })
          )
        );
        expect(nativeNavigationAvailable).toBe(true);
        expect(selectProjectSlug).not.toHaveBeenCalled();
        expect(container.querySelector('output')?.textContent).toBe(from);
      } else {
        await act(() => link?.click());
        expect(selectProjectSlug).toHaveBeenCalledWith('beta');
        expect(container.querySelector('output')?.textContent).toBe(
          '/projects/beta/agents?kind=event'
        );
      }
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  }
);

function Counts() {
  const { projects } = useProjectHeaderNavigation();
  const boardCounts = projects?.find((project) => project.slug === 'alpha')?.boardCounts;
  return (
    <output>
      {boardCounts ? `Working ${boardCounts.working} Waiting ${boardCounts.waiting}` : 'Loading'}
    </output>
  );
}
it.each([
  ['/projects/alpha/workspaces', true, 'Working 1 Waiting 1'],
  ['/projects/alpha/workspaces', false, 'Loading'],
])(
  'fills the selected project row from loaded workspaces at %s (%s)',
  async (path, loaded, expected) => {
    navState.boardCounts = loaded ? { working: 1, waiting: 1 } : undefined;
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(
          <MemoryRouter initialEntries={[path]}>
            <Counts />
          </MemoryRouter>
        )
      );
      expect(container.textContent).toBe(expected);
    } finally {
      await act(() => root.unmount());
      navState.boardCounts = undefined;
    }
  }
);

function MenuCounts() {
  const { projects, handleProjectMenuOpen } = useProjectHeaderNavigation();
  const boardCounts = projects?.find((project) => project.id === 'beta')?.boardCounts;
  return (
    <>
      <button onClick={handleProjectMenuOpen}>Open projects</button>
      <output>
        {boardCounts ? `Working ${boardCounts.working} Waiting ${boardCounts.waiting}` : 'None'}
      </output>
    </>
  );
}
it('loads menu counts on demand and hides cached counts after a failed refresh', async () => {
  navState.projects = [
    { id: 'alpha', slug: 'alpha', name: 'Alpha' },
    { id: 'beta', slug: 'beta', name: 'Beta' },
  ];
  menuCounts.refetch.mockImplementation(() => {
    menuCounts.data = [{ id: 'beta', boardCounts: { working: 3, waiting: 2 } }];
    return Promise.resolve({ data: menuCounts.data });
  });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () =>
    root.render(
      <MemoryRouter initialEntries={['/projects/alpha/workspaces']}>
        <MenuCounts />
      </MemoryRouter>
    );
  try {
    await act(render);
    expect(menuCounts.input).toEqual([
      { isArchived: false, includeBoardCounts: true },
      { enabled: false, select: expect.any(Function) },
    ]);
    expect(menuCounts.refetch).not.toHaveBeenCalled();
    expect(container.querySelector('output')?.textContent).toBe('None');
    await act(() => container.querySelector('button')?.click());
    await act(render);
    expect(navState.refetchProjects).toHaveBeenCalledOnce();
    expect(menuCounts.refetch).toHaveBeenCalledOnce();
    expect(container.querySelector('output')?.textContent).toBe('Working 3 Waiting 2');
    menuCounts.refetch.mockImplementationOnce(() => {
      menuCounts.error = new Error('Counts unavailable');
      return Promise.resolve({ isError: true });
    });
    await act(() => container.querySelector('button')?.click());
    await act(render);
    expect(container.querySelector('output')?.textContent).toBe('None');
  } finally {
    await act(() => root.unmount());
    navState.projects = [{ id: 'alpha', slug: 'alpha', name: 'Alpha' }];
    menuCounts.data = undefined;
    menuCounts.error = null;
  }
});

const headerResults: ReturnType<typeof useProjectHeaderNavigation>[] = [];
function HeaderResult({ pass }: { pass: number }) {
  headerResults.push(useProjectHeaderNavigation());
  return <output>{pass}</output>;
}
it('keeps the project list and handlers while the navigation data is unchanged', async () => {
  headerResults.length = 0;
  const root = createRoot(document.createElement('div'));
  const tree = (pass: number) => (
    <MemoryRouter initialEntries={['/projects/alpha/workspaces']}>
      <HeaderResult pass={pass} />
    </MemoryRouter>
  );
  try {
    await act(() => root.render(tree(1)));
    await act(() => root.render(tree(2)));
    const [first, last] = [headerResults[0], headerResults.at(-1)];
    expect(headerResults.length).toBeGreaterThan(1);
    expect(last?.projects).toBe(first?.projects);
    expect(last?.handleProjectMenuOpen).toBe(first?.handleProjectMenuOpen);
    expect(last?.handleProjectChange).toBe(first?.handleProjectChange);
    expect(last?.handleCurrentProjectSelect).toBe(first?.handleCurrentProjectSelect);
  } finally {
    await act(() => root.unmount());
  }
});
