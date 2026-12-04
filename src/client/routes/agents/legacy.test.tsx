// @vitest-environment jsdom
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SELECTED_PROJECT_KEY } from '@/client/lib/project-selection';
import { actFlushSync } from '@/test-utils/react-act';
import LegacyAgentsRoute from './legacy';

const mocks = vi.hoisted(() => ({ navigation: vi.fn() }));
vi.mock('@/client/features/navigation/navigation-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/client/features/navigation/navigation-context')>()),
  useNavigationProjects: mocks.navigation,
  useNavigationActions: () => ({ selectProjectSlug: vi.fn(), refetchProjects: vi.fn() }),
}));
vi.mock('@/client/lib/trpc', () => ({ trpc: {} }));

const projects = [
  { id: 'a', slug: 'alpha', name: 'Alpha' },
  { id: 'b', slug: 'beta', name: 'Beta' },
];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.navigation.mockReturnValue({ projects, projectsError: null, selectedProjectSlug: 'beta' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});
function Destination() {
  return createElement('output', null, useLocation().pathname);
}
function render() {
  const container = document.createElement('div');
  const root = createRoot(container);
  actFlushSync(() =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/agents'] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/agents', element: createElement(LegacyAgentsRoute) }),
          createElement(Route, { path: '*', element: createElement(Destination) })
        )
      )
    )
  );
  return { container, unmount: () => actFlushSync(() => root.unmount()) };
}

it('redirects to the selected project, not one another tab stored since', () => {
  localStorage.setItem(SELECTED_PROJECT_KEY, 'alpha');
  const view = render();
  expect(view.container.textContent).toBe('/projects/beta/agents');
  view.unmount();
});

it('falls back to the stored or first project when the selection names none', () => {
  mocks.navigation.mockReturnValue({ projects, projectsError: null, selectedProjectSlug: '' });
  localStorage.setItem(SELECTED_PROJECT_KEY, 'beta');
  const view = render();
  expect(view.container.textContent).toBe('/projects/beta/agents');
  view.unmount();
});
