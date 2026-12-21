// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type AppNavigationData, AppNavigationDataProvider } from '@/client/features/navigation';
import { setShortcutEnvironmentForTesting } from '@/client/lib/keyboard-shortcuts';
import { WORKSPACE_SWITCH_STATE } from '@/client/lib/workspace-navigation';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { WorkspaceSwitcher } from './workspace-switcher';

const day = (date: number) => new Date(Date.UTC(2026, 0, date));
function workspace(id: string, name: string, projectId: string, date: number) {
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId,
      name,
      ratchetEnabled: false,
      createdAt: day(date),
    }),
    kanbanColumn: 'WORKING' as const,
  };
}
const workspaces = [
  workspace('alpha', 'Alpha login fix', 'p1', 1),
  workspace('beta', 'Beta billing', 'p1', 2),
  workspace('gamma', 'Gamma docs', 'p1', 3),
];
const invoices = [workspace('invoice', 'Invoice export', 'p2', 4)];
const factory = { id: 'p1', slug: 'factory', name: 'Factory' };
const billing = { id: 'p2', slug: 'billing', name: 'Billing app' };

// Other projects' lists, keyed by project id, as the shared workspace query returns them.
const otherLists = vi.hoisted(
  () =>
    new Map<
      string,
      { data?: { workspaces: unknown[] }; isError?: boolean; error?: Error; refetch: () => void }
    >()
);
vi.mock('@/client/data/use-project-workspace-query', () => ({
  useProjectWorkspaceQueries: (ids: string[]) =>
    ids.map((id) => otherLists.get(id) ?? { refetch: () => undefined }),
}));

const navData: AppNavigationData = {
  projects: unsafeCoerce<AppNavigationData['projects']>([factory, billing]),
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
let locationState: unknown;
function LocationProbe() {
  const location = useLocation();
  path = location.pathname;
  locationState = location.state;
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
beforeEach(() => {
  otherLists.set('p2', { data: { workspaces: invoices }, refetch: () => undefined });
  otherLists.set('p1', { data: { workspaces }, refetch: () => undefined });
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
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Filter workspaces and projects"]'
  )!;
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

const dialog = () => document.querySelector('[role="dialog"]');
const headings = () =>
  [...document.querySelectorAll('[cmdk-group-heading]')].map((node) => node.textContent);

it('opens with ⌘P, lists the previous workspace first and returns to it with Enter', async () => {
  await render('alpha');
  await act(() => root.render(tree('beta')));

  const shortcut = await press({ key: 'p', metaKey: true });
  // The browser's print dialog must not open.
  expect(shortcut.defaultPrevented).toBe(true);
  expect(headings()).toEqual(['Recent', 'Factory', 'Projects', 'Billing app']);
  expect(options()).toEqual([
    { name: 'Alpha login fix', selected: true },
    { name: 'Gamma docs', selected: false },
    { name: 'Billing app', selected: false },
    { name: 'Invoice export', selected: false },
  ]);

  await press({ key: 'Enter' });
  expect(path).toBe('/projects/factory/workspaces/alpha');
  expect(locationState).toBe(WORKSPACE_SWITCH_STATE);
  expect(dialog()).toBeNull();
});

it('returns to the previous workspace in another project', async () => {
  await render('alpha');
  await act(() =>
    root.render(
      tree('invoice', {
        selectedProjectId: 'p2',
        selectedProjectSlug: 'billing',
        serverWorkspaces: invoices,
      })
    )
  );
  await press({ key: 'p', metaKey: true });
  expect(headings()[0]).toBe('Recent');
  expect(options()[0]).toEqual({ name: 'Alpha login fix', selected: true });
  // A row from another project names it.
  expect(document.querySelector('[role="option"]')?.textContent).toContain('Factory');
  await press({ key: 'Enter' });
  expect(path).toBe('/projects/factory/workspaces/alpha');
  expect(locationState).toBe(WORKSPACE_SWITCH_STATE);
});

it('searches every project and opens a project’s board', async () => {
  await render('beta');
  await press({ key: 'p', metaKey: true });
  await type('invoice');
  expect(options()).toEqual([{ name: 'Invoice export', selected: true }]);
  await type('bill');
  expect(options()[0]).toEqual({ name: 'Billing app', selected: true });
  await press({ key: 'Enter' });
  expect(path).toBe('/projects/billing/workspaces');
  expect(locationState).toBeNull();
});

it('says when nothing matches and closes on a second ⌘P', async () => {
  await render('beta');
  await press({ key: 'p', metaKey: true });
  await type('zzz nothing');
  expect(options()).toEqual([]);
  expect(dialog()?.textContent).toContain('Nothing matches');
  await press({ key: 'p', metaKey: true });
  expect(dialog()).toBeNull();
});

it('marks a project still loading and retries one that failed without closing', async () => {
  otherLists.set('p2', { refetch: () => undefined });
  await render('beta');
  await press({ key: 'p', metaKey: true });
  expect(dialog()?.textContent).toContain('Loading workspaces…');
  // An unknown count reads as neither "1 working" nor "Nothing active".
  expect(dialog()?.textContent).toContain('Open board');

  const refetch = vi.fn();
  otherLists.set('p2', { isError: true, error: new Error('down'), refetch });
  await act(() => root.render(tree('beta')));
  await type('billing');
  expect(options().map((option) => option.name)).toEqual([
    'Billing app',
    "Couldn't load workspaces. Retry",
  ]);
  await press({ key: 'ArrowDown' });
  await press({ key: 'Enter' });
  expect(refetch).toHaveBeenCalledOnce();
  expect(dialog()).not.toBeNull();

  // Its workspaces are unknown, so no search claims "Nothing matches".
  await type('zzz nothing');
  expect(options().map((option) => option.name)).toEqual(["Couldn't load workspaces. Retry"]);
  expect(dialog()?.textContent).toContain('Billing app');
  expect(dialog()?.textContent).not.toContain('Nothing matches');
});

it('keeps a project’s cached workspaces when refreshing them fails, with a retry', async () => {
  const refetch = vi.fn();
  otherLists.set('p2', {
    data: { workspaces: invoices },
    isError: true,
    error: new Error('down'),
    refetch,
  });
  await render('beta');
  await press({ key: 'p', metaKey: true });
  await type('billing');
  expect(options().map((option) => option.name)).toEqual(
    expect.arrayContaining(['Invoice export', "Couldn't refresh workspaces. Retry"])
  );
});

it('shows projects loading, then focuses the filter when they arrive', async () => {
  await render('beta', { projects: undefined });
  const shortcut = await press({ key: 'p', metaKey: true });
  expect(shortcut.defaultPrevented).toBe(true);
  expect(dialog()?.textContent).toContain('Loading projects…');
  await act(() => root.render(tree('beta')));
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Filter workspaces and projects');
});

it('moves selection without rescoring workspaces and resets it on a new query', async () => {
  const readName = vi.fn(() => 'Delta login fix');
  const tracked = {
    ...workspace('tracked', 'Delta login fix', 'p1', 4),
    get name() {
      return readName();
    },
  };
  const serverWorkspaces = [tracked, ...workspaces];
  await render(undefined, { serverWorkspaces });
  await press({ key: 'p', metaKey: true });
  await type('fac');
  expect(readName).toHaveBeenCalled();
  readName.mockClear();
  await press({ key: 'ArrowDown' });
  expect(options()[1]?.selected).toBe(true);
  expect(readName).not.toHaveBeenCalled();

  const selected = options()[1]?.name;
  await act(() => root.render(tree(undefined, { serverWorkspaces: [...serverWorkspaces] })));
  expect(options().find((option) => option.selected)?.name).toBe(selected);
  await type('fact');
  expect(options()[0]?.selected).toBe(true);
});

it('starts at the first result when reopened during the exit animation', async () => {
  // Radix reads a live style object during close. jsdom returns a snapshot.
  const computed = window.getComputedStyle.bind(window);
  const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = computed(element);
    if (element.getAttribute('role') === 'dialog') {
      Object.defineProperty(style, 'animationName', {
        get: () => (element.getAttribute('data-state') === 'closed' ? 'fade-out' : 'fade-in'),
      });
    }
    return style;
  });
  try {
    await render('beta');
    const shortcut = { key: 'p', metaKey: true };
    await press(shortcut);
    await press({ key: 'ArrowDown' });
    expect(options()[1]?.selected).toBe(true);
    await press(shortcut);
    expect(dialog()?.getAttribute('data-state')).toBe('closed');
    await press(shortcut);
    expect(options()[0]?.selected).toBe(true);
  } finally {
    styles.mockRestore();
  }
});
