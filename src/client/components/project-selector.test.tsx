// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stubRadixLayout } from '@/client/testing/user-settings-queries.test-harness';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ProjectSelectorDropdown } from './project-selector';
const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => viewport.isMobile }));
vi.mock('@/hooks/use-overlay-positioning', () => ({ useOverlayPositioning: () => ({}) }));
const change = vi.fn();
const current = vi.fn();
const retry = vi.fn();
const menuOpen = vi.fn();
let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => {
  // Tooltips reopen when focus returns to their trigger after a menu closes.
  stubRadixLayout();
  vi.clearAllMocks();
  viewport.isMobile = false;
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(async () => {
  await cleanup?.();
  vi.unstubAllGlobals();
});
async function render(
  path = '/projects/alpha/reviews',
  open = true,
  showCounts = false,
  projects: Array<{
    id: string;
    slug: string;
    name: string;
    kind?: string;
    boardCounts?: { working: number; waiting: number };
  }> = [
    { id: 'a', slug: 'alpha', name: 'Alpha', boardCounts: { working: 3, waiting: 2 } },
    { id: 'b', slug: 'beta', name: 'Beta', boardCounts: { working: 0, waiting: 0 } },
  ]
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <TooltipProvider>
          <ProjectSelectorDropdown
            selectedProjectSlug="alpha"
            projects={projects}
            onMenuOpen={menuOpen}
            onProjectChange={change}
            onCurrentProjectSelect={current}
            onRetryProjects={retry}
            selectedBoardCounts={showCounts ? { working: 3, waiting: 2 } : undefined}
          />
        </TooltipProvider>
      </MemoryRouter>
    )
  );
  cleanup = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  const trigger = container.querySelector('button[aria-label^="Open project menu"]');
  expect(trigger).not.toBeNull();
  if (!open) {
    return container;
  }
  await act(() =>
    trigger?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    )
  );
  return container;
}
function item(label: string) {
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) =>
      element.querySelector('[data-project-name]')?.textContent === label ||
      element.textContent === label
  );
  expect(entry, `Missing menuitem ${label}`).toBeDefined();
  return entry!;
}
it('uses section-preserving project links and real command menu items', async () => {
  await render();
  expect(item('Beta').getAttribute('href')).toBe('/projects/beta/reviews');
  expect(item('Alpha').getAttribute('href')).toBe('/projects/alpha/workspaces');
  expect(item('+ Create project').getAttribute('href')).toBe('/projects/new');
  expect(item('Manage projects…').getAttribute('href')).toBe('/projects');
});
it('switches using keyboard activation', async () => {
  await render();
  await act(() =>
    item('Beta').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
  );
  expect(change).toHaveBeenCalledWith('beta');
});
it.each([
  { ctrlKey: true },
  { metaKey: true },
  { shiftKey: true },
  { altKey: true },
  { button: 1 },
])('preserves native modified project clicks %j', async (options) => {
  await render();
  // Block native navigation after React sees the event, without changing its input.
  const preventNavigation = (event: Event) => event.preventDefault();
  document.addEventListener('click', preventNavigation, { once: true });
  await act(() =>
    item('Beta').dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, ...options })
    )
  );
  expect(change).not.toHaveBeenCalled();
});
it('retries project loading without switching projects', async () => {
  await render();
  await act(() => item('Retry projects').click());
  expect(retry).toHaveBeenCalledOnce();
  expect(change).not.toHaveBeenCalled();
});

function menuItems() {
  return document.querySelectorAll('[role="menuitem"]');
}
async function pointerOpen(trigger: Element | null | undefined) {
  await act(() => {
    trigger?.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
    (trigger as HTMLElement | null | undefined)?.click();
  });
}

it('opens the board from the desktop project name and the menu only from the caret', async () => {
  const container = await render('/projects/alpha/reviews', false);
  const name = container.querySelector<HTMLAnchorElement>('a[title="Alpha"]');
  expect(name?.textContent).toBe('Alpha');
  expect(name?.getAttribute('href')).toBe('/projects/alpha/workspaces');
  await act(() => name?.click());
  expect(current).toHaveBeenCalledOnce();
  expect(menuItems()).toHaveLength(0);
  expect(menuOpen).not.toHaveBeenCalled();
  const caret = container.querySelector('button[aria-label="Open project menu: Alpha"]');
  expect(caret?.textContent).toBe('');
  await pointerOpen(caret);
  expect(item('Beta')).toBeDefined();
  expect(current).toHaveBeenCalledOnce();
});

it('preserves native modified clicks on the desktop project name', async () => {
  const container = await render('/projects/alpha/reviews', false);
  const preventNavigation = (event: Event) => event.preventDefault();
  document.addEventListener('click', preventNavigation, { once: true });
  await act(() =>
    container
      .querySelector('a[title="Alpha"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
  );
  expect(current).not.toHaveBeenCalled();
});

it('opens the menu from the project name on phones without navigating to the board', async () => {
  viewport.isMobile = true;
  const container = await render('/projects/alpha/reviews', false);
  expect(container.querySelector('a')).toBeNull();
  const name = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Alpha')
  );
  expect(name?.getAttribute('aria-label')).toBe('Open project menu: Alpha');
  await pointerOpen(name);
  expect(item('Beta')).toBeDefined();
  expect(current).not.toHaveBeenCalled();
});

it('shows each project count only inside the menu, including zero counts', async () => {
  const container = await render('/projects/alpha/reviews', false);
  expect(container.querySelector('[data-slot="badge"]')).toBeNull();
  await act(() =>
    container
      .querySelector('button')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  );
  expect(menuOpen).toHaveBeenCalledOnce();
  expect(item('Alpha').textContent).toContain('Needs attention 2 Working 3');
  expect(item('Beta').textContent).toContain('Needs attention 0 Working 0');
});

it('shows the selected project counts beside its name when asked', async () => {
  const container = await render('/projects/alpha/workspaces', false, true);
  const pills = container
    .querySelector('a[title="Alpha"]')
    ?.parentElement?.querySelector('[data-testid="project-board-counts"]');
  expect(
    [...(pills?.querySelectorAll('[data-slot="badge"]') ?? [])].map((pill) => [
      pill.getAttribute('data-variant'),
      pill.textContent,
    ])
  ).toEqual([
    ['warning', '2'],
    ['secondary', '3'],
  ]);
  const name = container.querySelector('a[title="Alpha"]');
  const description = document.getElementById(name?.getAttribute('aria-describedby') ?? '');
  expect(description?.textContent).toBe('Needs attention 2 Working 3');
});

it('keeps the selected project counts off phones', async () => {
  viewport.isMobile = true;
  const container = await render('/projects/alpha/workspaces', false, true);
  expect(container.querySelector('[data-testid="project-board-counts"]')).toBeNull();
});

it('marks the Chief of Staff with an icon and separates it from the other projects', async () => {
  await render('/projects/alpha/reviews', true, false, [
    { id: 'c', slug: 'chief-of-staff', name: 'Chief of Staff', kind: 'CHIEF_OF_STAFF' },
    { id: 'a', slug: 'alpha', name: 'Alpha' },
  ]);
  const pinned = item('Chief of Staff');
  expect(pinned.querySelector('svg')).not.toBeNull();
  expect(item('Alpha').querySelector('svg')).toBeNull();
  const menu = pinned.closest('[role="menu"]');
  const separators = menu?.querySelectorAll('[role="separator"]') ?? [];
  // One after the pinned project, one before the commands.
  expect(separators).toHaveLength(2);
  expect(pinned.nextElementSibling?.getAttribute('role')).toBe('separator');
});
