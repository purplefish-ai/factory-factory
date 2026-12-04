// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppLayout } from './resizable-layout';

const { navigation, sidebar, header } = vi.hoisted(() => ({
  navigation: {
    projects: undefined as { slug: string }[] | undefined,
    projectsError: null as Error | null,
  },
  sidebar: { isMobile: false, open: true, openMobile: false, crash: false },
  header: { crash: false },
}));
vi.mock('@/client/layouts/app-shell/app-shortcuts', () => ({ AppShortcuts: () => null }));
vi.mock('@/client/features/navigation', () => ({
  useNavigationProjects: () => navigation,
  AppNavigationProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/client/layouts/app-shell/use-sidebar-default-open', () => ({
  useRouteSidebarState: () => [true, vi.fn()],
}));
vi.mock('@/client/components/app-header-context', () => ({
  AppHeaderProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/components/ui/sidebar', () => ({
  SidebarProvider: ({ children }: { children: ReactNode }) => children,
  useSidebar: () => sidebar,
}));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/client/layouts/app-shell/app-sidebar', () => ({
  AppSidebar: () => {
    if (sidebar.crash) {
      throw new Error('Sidebar exploded');
    }
    return <aside>Project navigation</aside>;
  },
}));
vi.mock('@/client/layouts/app-shell/app-header', () => ({
  AppHeader: ({ showSidebarToggle = true }: { showSidebarToggle?: boolean }) => {
    if (header.crash) {
      throw new Error('Header exploded');
    }
    return <header>{showSidebarToggle ? <button>Toggle sidebar</button> : null}</header>;
  },
}));
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(sidebar, { isMobile: false, open: true, openMobile: false, crash: false });
  header.crash = false;
});

it('contains a header crash in its place and keeps the sidebar and page', async () => {
  vi.stubGlobal('reportError', vi.fn());
  header.crash = true;
  navigation.projects = [{ slug: 'alpha' }];
  navigation.projectsError = null;
  const container = document.createElement('div');
  const root = createRoot(container, { onCaughtError: () => undefined });
  await act(() =>
    root.render(
      <AppLayout banners={<div data-testid="notices">Setup warnings</div>}>
        Project content
      </AppLayout>
    )
  );
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Couldn't show the header");
  expect(alert?.textContent).toContain('Header exploded');
  expect(alert?.nextElementSibling?.getAttribute('data-testid')).toBe('notices');
  expect(container.querySelector('aside')?.textContent).toBe('Project navigation');
  expect(container.querySelector('main')?.textContent).toBe('Project content');
  await act(() => root.unmount());
});

it.each([
  [false, true, false, true],
  [false, false, false, false],
  [true, true, false, false],
  [true, false, true, true],
])(
  'contains a sidebar crash in its place (mobile %s, open %s, sheet open %s)',
  async (isMobile, open, openMobile, visible) => {
    vi.stubGlobal('reportError', vi.fn());
    Object.assign(sidebar, { isMobile, open, openMobile, crash: true });
    navigation.projects = [{ slug: 'alpha' }];
    navigation.projectsError = null;
    const container = document.createElement('div');
    const root = createRoot(container, { onCaughtError: () => undefined });
    await act(() => root.render(<AppLayout>Project content</AppLayout>));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't show the sidebar");
    expect(alert?.classList.contains('hidden')).toBe(!visible);
    expect(container.querySelector('main')?.textContent).toBe('Project content');
    expect(container.querySelector('header button')).not.toBeNull();
    await act(() => root.unmount());
  }
);
it.each([
  [[], null, false],
  [undefined, null, true],
  [undefined, new Error('Offline'), true],
  [[], new Error('Refresh failed'), true],
  [[{ slug: 'alpha' }], null, true],
])('keeps navigation available for projects %j with error %s', async (projects, error, visible) => {
  navigation.projects = projects;
  navigation.projectsError = error;
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(() => root.render(<AppLayout>Project content</AppLayout>));
  expect(Boolean(container.querySelector('aside'))).toBe(visible);
  expect(Boolean(container.querySelector('header button'))).toBe(visible);
  expect(container.querySelector('main')?.textContent).toBe('Project content');
  await act(() => root.unmount());
});

it('places global notices after the header and before page content', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(() =>
    root.render(
      <AppLayout banners={<div data-testid="notices">Setup warnings</div>}>Page content</AppLayout>
    )
  );
  const header = container.querySelector('header');
  expect(header?.nextElementSibling?.getAttribute('data-testid')).toBe('notices');
  expect(container.querySelector('main')?.textContent).toBe('Page content');
  await act(() => root.unmount());
});
