// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ProjectHeaderNavigation } from './project-header';

vi.mock('@/client/features/navigation/navigation-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/client/features/navigation/navigation-context')>()),
  useNavigationProjects: () => ({
    projects: [{ id: 'active', slug: 'active', name: 'Active project' }],
    projectsError: null,
    selectedProjectSlug: 'active',
  }),
  useNavigationActions: () => ({ selectProjectSlug: vi.fn(), refetchProjects: vi.fn() }),
  useNavigationSummary: () => ({ boardCounts: undefined }),
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    project: {
      list: { useQuery: () => ({ data: undefined, error: null, refetch: vi.fn() }) },
    },
  },
}));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
it('shows the explicit archived project alongside active project choices without section tabs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <MemoryRouter initialEntries={['/projects/archived/agents/task?old=1']}>
          <TooltipProvider>
            <ProjectHeaderNavigation
              project={{ id: 'archived-id', slug: 'archived', name: 'Archived owner' }}
            />
          </TooltipProvider>
        </MemoryRouter>
      )
    );
    expect(container.querySelector('button[aria-label^="Open project menu"]')).not.toBeNull();
    expect(container.querySelector('nav')).toBeNull();
    // The project name's board link is the only link; there are no section tabs.
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/projects/archived/workspaces',
    ]);
    await act(() =>
      container
        .querySelector('[aria-label^="Open project menu"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    );
    const options = [...document.querySelectorAll('[role="menuitem"]')].map(
      (option) => option.textContent
    );
    expect(options).toContain('Archived owner');
    expect(options).toContain('Active project');
    expect(options).toContain('+ Create project');
    expect(options).toContain('Manage projects…');
  } finally {
    await act(() => root.unmount());
  }
});
