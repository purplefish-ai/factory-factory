// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { setShortcutEnvironmentForTesting } from '@/client/lib/keyboard-shortcuts';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { WorkspaceSwitcher } from './workspace-switcher';

const day = (date: number) => new Date(Date.UTC(2026, 0, date));
const workspaces = [
  { id: 'alpha', name: 'Alpha login fix', createdAt: day(1) },
  { id: 'beta', name: 'Beta billing', createdAt: day(2) },
  { id: 'gamma', name: 'Gamma docs', createdAt: day(3) },
].map(({ id, name, createdAt }) => ({
  ...createOptimisticWorkspaceSummary({
    id,
    projectId: 'p1',
    name,
    ratchetEnabled: false,
    createdAt,
  }),
  kanbanColumn: 'WORKING' as const,
}));
const navData: AppNavigationData = {
  projects: [],
  projectsError: null,
  refetchProjects: vi.fn(),
  selectedProjectSlug: 'factory',
  selectProjectSlug: vi.fn(),
  selectedProjectId: 'p1',
  issueProvider: 'GITHUB',
  serverWorkspaces: workspaces,
  reviewCount: 0,
  agentsSummary: undefined,
  currentWorkspaceId: undefined,
};

let root: Root;
let path = '';
function LocationProbe() {
  path = useLocation().pathname;
  return null;
}
function tree(currentWorkspaceId: string | undefined, overrides: Partial<AppNavigationData> = {}) {
  return (
    <MemoryRouter initialEntries={['/projects/factory/workspaces']}>
      <AppNavigationDataProvider value={{ ...navData, currentWorkspaceId, ...overrides }}>
        <WorkspaceSwitcher />
        <LocationProbe />
      </AppNavigationDataProvider>
    </MemoryRouter>
  );
}

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  setShortcutEnvironmentForTesting({ platform: 'mac' });
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = '';
  localStorage.clear();
});

async function render(currentWorkspaceId?: string, overrides: Partial<AppNavigationData> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(() => root.render(tree(currentWorkspaceId, overrides)));
}

async function press(init: KeyboardEventInit) {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(() => target.dispatchEvent(event));
  return event;
}

async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Filter workspaces"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(() => {
    setValue.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const options = () =>
  [...document.querySelectorAll('[role="option"]')].map((option) => ({
    name: option.querySelector('.text-sm')?.textContent,
    selected: option.getAttribute('aria-selected') === 'true',
  }));

it('opens with ⌘P, lists the previous workspace first and returns to it with Enter', async () => {
  await render('alpha');
  await act(() => root.render(tree('beta')));

  const shortcut = await press({ key: 'p', metaKey: true });
  // The browser's print dialog must not open.
  expect(shortcut.defaultPrevented).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Recent');
  expect(options()).toEqual([
    { name: 'Alpha login fix', selected: true },
    { name: 'Gamma docs', selected: false },
  ]);

  await press({ key: 'Enter' });
  expect(path).toBe('/projects/factory/workspaces/alpha');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('filters as you type and opens the best match', async () => {
  await render('beta');
  await press({ key: 'p', metaKey: true });
  await type('gam');
  expect(options()).toEqual([{ name: 'Gamma docs', selected: true }]);
  await press({ key: 'Enter' });
  expect(path).toBe('/projects/factory/workspaces/gamma');
});

it('says when nothing else matches and closes on a second ⌘P', async () => {
  await render('beta');
  await press({ key: 'p', metaKey: true });
  await type('billing');
  expect(options()).toEqual([]);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    'No other workspace matches'
  );
  await press({ key: 'p', metaKey: true });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('shows loading, then a retryable error, instead of claiming there are no workspaces', async () => {
  await render('beta', { serverWorkspaces: undefined });
  await press({ key: 'p', metaKey: true });
  const dialog = () => document.querySelector('[role="dialog"]')!;
  expect(dialog().textContent).toContain('Loading workspaces…');
  expect(dialog().textContent).not.toContain('No other workspaces');

  const retry = vi.fn();
  await act(() =>
    root.render(
      tree('beta', {
        serverWorkspaces: undefined,
        serverWorkspacesError: { message: 'Database offline', isRetrying: false, retry },
      })
    )
  );
  expect(dialog().textContent).toContain("Couldn't load workspaces");
  const button = [...dialog().querySelectorAll('button')].find((node) =>
    node.textContent?.includes('Retry')
  )!;
  await act(() => button.click());
  expect(retry).toHaveBeenCalledOnce();

  await act(() => root.render(tree('beta')));
  expect(options().map((option) => option.name)).toEqual(['Gamma docs', 'Alpha login fix']);
  // The filter that replaces the error takes focus, so typing works at once.
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Filter workspaces');
});
