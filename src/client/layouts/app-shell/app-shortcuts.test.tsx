// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { expect, it, vi } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { AppShortcuts } from './app-shortcuts';

vi.mock('@/client/components/mark-attention-done', () => ({
  useMarkAttentionDone: () => ({ pending: false, markDone: vi.fn() }),
}));
vi.mock('@/client/features/navigation', () => ({
  useActiveChatRef: () => null,
  useNavigationProjects: () => ({ selectedProjectId: 'p', selectedProjectSlug: 'repo' }),
  useNavigationWorkspaces: () => ({
    currentWorkspaceId: useLocation().pathname.split('/').at(-1),
    serverWorkspaces: rows,
  }),
}));
vi.mock('./workspace-switcher', () => ({ WorkspaceSwitcher: () => null }));

const rows = ['a', 'b', 'c'].map((id, index) =>
  createOptimisticWorkspaceSummary({
    id,
    projectId: 'p',
    name: id,
    ratchetEnabled: false,
    createdAt: new Date(3 - index),
  })
);

function Path() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

it('steps from the committed workspace when a chat link supersedes a pending step', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const down = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true }));
  };
  try {
    await act(() =>
      root.render(
        <MemoryRouter initialEntries={['/projects/repo/workspaces/a']}>
          <AppShortcuts />
          <Link to="?session=other">Other chat</Link>
          <Path />
        </MemoryRouter>
      )
    );
    const path = () => container.querySelector('output')?.textContent;
    await act(() => {
      down();
      container.querySelector('a')!.click();
    });
    expect(path()).toBe('/projects/repo/workspaces/a?session=other');
    await act(down);
    expect(path()).toBe('/projects/repo/workspaces/b');
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
