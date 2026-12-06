// @vitest-environment jsdom
import { act, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { expect, it, vi } from 'vitest';
import { Root } from './root';

vi.mock('@/client/data/providers', () => ({
  TRPCProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/client/data/project-queries', () => ({
  useProjects: () => ({ projects: [] }),
}));
vi.mock('@/client/components/theme-provider', () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
  useTheme: () => ({ theme: 'dark', resolvedTheme: 'dark', setTheme: () => undefined }),
}));
vi.mock('@/client/components/appearance-provider', () => ({
  AppearanceProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/client/layouts/app-shell/resizable-layout', () => ({
  AppLayout: ({ children, banners }: { children: ReactNode; banners?: ReactNode }) => (
    <>
      {banners}
      {children}
    </>
  ),
}));
vi.mock('@/client/layouts/app-shell/factory-update-banner', async (original) => {
  const { FactoryUpdateBannerContent } =
    await original<typeof import('@/client/layouts/app-shell/factory-update-banner')>();
  return {
    FactoryUpdateBanner: () => (
      <FactoryUpdateBannerContent
        updates={{
          currentVersion: '0.5.3',
          automaticUpdate: true,
          manualCommand: 'Use the original installation method.',
          status: { phase: 'idle' },
          notices: [
            {
              id: 'factory-factory',
              label: 'Factory Factory',
              currentVersion: '0.5.3',
              latestVersion: '0.5.4',
            },
            { id: 'claude', label: 'Claude', currentVersion: '0.3.315', latestVersion: '0.3.316' },
          ],
        }}
        onUpdate={() => undefined}
        onCancel={() => undefined}
        onDismiss={() => undefined}
      />
    ),
  };
});
vi.mock('@/client/layouts/app-shell/cli-health-banner', () => ({ CLIHealthBanner: () => null }));
vi.mock('@/client/layouts/app-shell/tool-audit-banner', () => ({ ToolAuditBanner: () => null }));
vi.mock('@/client/layouts/app-shell/model-catalog-warning', () => ({
  ModelCatalogWarning: () => null,
}));
vi.mock('@/client/features/workspace/workspace-notification-manager', () => ({
  WorkspaceNotificationManager: () => null,
}));
vi.mock('@/components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('@/hooks/use-visual-viewport-height', () => ({
  useVisualViewportHeight: () => ({ height: '100vh', offsetTop: '0px' }),
}));
function Location() {
  const { pathname, search } = useLocation();
  return (
    <output>
      {pathname}
      {search}
    </output>
  );
}
it.each([
  ['/agents/archived-agent', '/agents/archived-agent'],
  ['/AGENTS/archived-agent/', '/AGENTS/archived-agent/'],
  ['/reviews?repo=archived/repository&pr=12', '/reviews?repo=archived/repository&pr=12'],
  ['/Reviews/?repo=archived/repository&pr=12', '/Reviews/?repo=archived/repository&pr=12'],
  ['/projects/archived/agents/agent', '/projects/archived/agents/agent'],
  ['/admin/project?project=archived', '/admin/project?project=archived'],
  ['/admin/project', '/admin/project'],
  ['/agents', '/projects/new'],
  ['/reviews', '/projects/new'],
])(
  'allows explicit owner resolution before onboarding with no active projects: %s',
  async (path, expected) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/" element={<Root />}>
                <Route path="*" element={<Location />} />
              </Route>
            </Routes>
          </MemoryRouter>
        )
      );
      expect(container.querySelector('output')?.textContent).toBe(expected);
    } finally {
      await act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  }
);

it('offers reload rather than an ineffective retry for a rejected route chunk', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('reportError', vi.fn());
  const FailedRoute = lazy(() => Promise.reject(new Error('Route chunk unavailable')));
  const container = document.createElement('div');
  const root = createRoot(container, { onCaughtError: () => undefined });
  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/projects/demo']}>
          <Routes>
            <Route path="/" element={<Root />}>
              <Route path="projects/demo" element={<FailedRoute />} />
            </Route>
          </Routes>
        </MemoryRouter>
      )
    );
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Route chunk unavailable');
    const labels = Array.from(
      alert?.querySelectorAll('button') ?? [],
      (button) => button.textContent
    );
    expect(labels).toContain('Reload');
    expect(labels).toContain('Copy details');
    expect(labels).not.toContain('Try again');
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('renders one shared update prompt for application and bundled runtime releases', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <MemoryRouter initialEntries={['/projects/demo']}>
          <Routes>
            <Route path="/" element={<Root />}>
              <Route path="*" element={<Location />} />
            </Route>
          </Routes>
        </MemoryRouter>
      )
    );
    const banners = container.querySelectorAll('[aria-label="Application updates"]');
    expect(banners).toHaveLength(1);
    expect(banners[0]?.textContent).toContain('Factory Factory update available');
    expect(banners[0]?.textContent).toContain('Claude update available');
    expect(
      [...banners[0]!.querySelectorAll('button')].filter(
        (button) => button.textContent === 'Update'
      )
    ).toHaveLength(1);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
