// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectHeaderNavigation } from '@/client/layouts/app-shell/project-header';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import { stubRadixLayout } from '@/client/testing/user-settings-queries.test-harness';
import { TooltipProvider } from '@/components/ui/tooltip';
import { settle, waitForCheck } from '@/test-utils/react-act';
import { ReviewDashboard } from './review-dashboard';

const mocks = vi.hoisted(() => ({ approve: vi.fn(), open: vi.fn() }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/client/features/navigation/navigation-context', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigationProjects: () => ({
    projects: [
      { id: 'b', slug: 'beta', name: 'Beta' },
      { id: 'a', slug: 'alpha', name: 'Alpha' },
    ],
    projectsError: null,
    selectedProjectSlug: 'beta',
  }),
  useNavigationActions: () => ({ selectProjectSlug: vi.fn(), refetchProjects: vi.fn() }),
  useNavigationSummary: () => ({ boardCounts: undefined }),
}));
const reviewRequests = {
  prs: [1, 2].map((number) => ({
    number,
    repository: { nameWithOwner: 'o/r' },
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    author: { login: 'author' },
    createdAt: '2026-01-01T00:00:00Z',
    isDraft: false,
    reviewDecision: 'REVIEW_REQUIRED',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
  })),
  health: { isInstalled: true, isAuthenticated: true },
  error: null,
};
beforeEach(() => {
  // Tooltips reopen when focus returns to their trigger after a menu closes.
  stubRadixLayout();
  vi.clearAllMocks();
  vi.spyOn(window, 'open').mockImplementation(mocks.open);
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <StoryTrpcProvider
        handlers={{
          'prReview.listReviewRequests': () => reviewRequests,
          'prReview.submitReview': () => ({ success: true }),
        }}
        onRequest={(path, input) => {
          if (path === 'prReview.submitReview') {
            mocks.approve(input);
          }
        }}
      >
        <MemoryRouter initialEntries={['/projects/beta/reviews']}>
          <TooltipProvider>
            <ProjectHeaderNavigation project={{ id: 'b', slug: 'beta', name: 'Beta' }} />
          </TooltipProvider>
          <ReviewDashboard project={{ id: 'b', githubOwner: 'o', githubRepo: 'r' }} />
        </MemoryRouter>
      </StoryTrpcProvider>
    )
  );
  await waitForCheck(() => expect(selected(container)).toBe('PR 1'));
  return {
    container,
    cleanup: async () => {
      await act(() => root.unmount());
      container.remove();
    },
  };
}
async function key(
  target: EventTarget,
  value: string,
  options: KeyboardEventInit = {},
  consumed = false
) {
  const event = new KeyboardEvent('keydown', {
    key: value,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  if (consumed) {
    event.preventDefault();
  }
  await act(() => {
    target.dispatchEvent(event);
  });
  // An approval reaches the transport after the mutation's first microtasks.
  await settle(1);
}
/** Every review shortcut, with approval as its deliberate Shift+A chord. */
const reviewShortcutPresses: [string, KeyboardEventInit][] = [
  ['A', { shiftKey: true }],
  ['o', {}],
  ['j', {}],
  ['k', {}],
];
async function approveChord(target: EventTarget) {
  await key(target, 'A', { shiftKey: true });
}
function selected(container: HTMLElement) {
  return container.querySelector('button.bg-muted [title^="PR "]')?.textContent;
}
it('lets actual project-selector typeahead consume review shortcuts without approving, opening, or changing selection', async () => {
  const view = await render();
  try {
    await key(view.container.querySelector('[aria-label^="Open project menu"]')!, 'ArrowDown');
    const option = document.querySelector('[role="menu"] [role="menuitem"]');
    expect(option).not.toBeNull();
    for (const [value, options] of reviewShortcutPresses) {
      await key(option!, value, options);
    }
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(selected(view.container)).toBe('PR 1');
  } finally {
    await view.cleanup();
  }
});
it.each([
  ['consumed', {}, true],
  ['control', { ctrlKey: true }, false],
  ['command', { metaKey: true }, false],
  ['alt', { altKey: true }, false],
])('yields to %s keyboard events', async (_label, options, consumed) => {
  const view = await render();
  try {
    await key(document.body, 'A', { shiftKey: true, ...options }, consumed);
    expect(mocks.approve).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});
it('does not approve on a plain or caps-lock a, only on Shift+A', async () => {
  const view = await render();
  try {
    await key(document.body, 'a');
    await key(document.body, 'A');
    expect(mocks.approve).not.toHaveBeenCalled();
    await approveChord(document.body);
    expect(mocks.approve).toHaveBeenCalledExactlyOnceWith({
      repo: 'o/r',
      number: 1,
      action: 'approve',
    });
  } finally {
    await view.cleanup();
  }
});
it('ignores Shift with navigation and open shortcuts', async () => {
  const view = await render();
  try {
    await key(document.body, 'J', { shiftKey: true });
    await key(document.body, 'O', { shiftKey: true });
    expect(selected(view.container)).toBe('PR 1');
    expect(mocks.open).not.toHaveBeenCalled();
  } finally {
    await view.cleanup();
  }
});
it.each([
  'combobox',
  'listbox',
  'option',
  'menu',
  'menuitem',
  'dialog',
  'alertdialog',
  'textbox',
  'contenteditable',
])('yields to a focused %s context', async (role) => {
  const view = await render();
  const context = document.createElement('div');
  if (role === 'contenteditable') {
    context.setAttribute('contenteditable', 'true');
  } else {
    context.setAttribute('role', role);
  }
  const target = document.createElement('span');
  context.append(target);
  document.body.append(context);
  try {
    await approveChord(target);
    await key(target, 'j');
    await key(target, 'o');
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(selected(view.container)).toBe('PR 1');
  } finally {
    context.remove();
    await view.cleanup();
  }
});
it('preserves deliberate page-level selection, approval, and open shortcuts', async () => {
  const view = await render();
  try {
    await key(document.body, 'j');
    expect(selected(view.container)).toBe('PR 2');
    await approveChord(document.body);
    expect(mocks.approve).toHaveBeenLastCalledWith({ repo: 'o/r', number: 2, action: 'approve' });
    await key(document.body, 'k');
    await key(document.body, 'o');
    expect(selected(view.container)).toBe('PR 1');
    expect(mocks.open).toHaveBeenCalledWith(
      'https://github.com/o/r/pull/1',
      '_blank',
      'noopener,noreferrer'
    );
  } finally {
    await view.cleanup();
  }
});

it('preserves review shortcuts after focusing and selecting an actual PRInboxItem row', async () => {
  const view = await render();
  try {
    const row = view.container.querySelector('[title="PR 1"]')?.closest('button');
    expect(row).toBeInstanceOf(HTMLButtonElement);
    await act(() => {
      row!.focus();
      row!.click();
    });
    expect(document.activeElement).toBe(row);
    await key(row!, 'j');
    expect(selected(view.container)).toBe('PR 2');
    const nextRow = view.container.querySelector('[title="PR 2"]')?.closest('button');
    expect(document.activeElement).toBe(nextRow);
    await approveChord(row!);
    expect(mocks.approve).not.toHaveBeenCalled();
    await approveChord(nextRow!);
    expect(mocks.approve).toHaveBeenLastCalledWith({ repo: 'o/r', number: 2, action: 'approve' });
    await key(nextRow!, 'k');
    await key(row!.querySelector('[title="PR 1"]')!, 'o');
    expect(selected(view.container)).toBe('PR 1');
    expect(mocks.open).toHaveBeenCalledWith(
      'https://github.com/o/r/pull/1',
      '_blank',
      'noopener,noreferrer'
    );
  } finally {
    await view.cleanup();
  }
});
it.each(['dialog', 'menu'])(
  'keeps %s precedence over focused review-row shortcuts',
  async (role) => {
    const view = await render();
    try {
      view.container.setAttribute('role', role);
      const row = view.container.querySelector('[title="PR 1"]')?.closest('button');
      await act(() => row!.focus());
      for (const [value, options] of reviewShortcutPresses) {
        await key(row!, value, options);
      }
      expect(mocks.approve).not.toHaveBeenCalled();
      expect(mocks.open).not.toHaveBeenCalled();
      expect(selected(view.container)).toBe('PR 1');
    } finally {
      await view.cleanup();
    }
  }
);
it('keeps unrelated shared-header buttons outside the review-row exception', async () => {
  const view = await render();
  try {
    const projectButton = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Open project menu"]'
    );
    expect(projectButton).not.toBeNull();
    await act(() => projectButton!.focus());
    for (const [value, options] of reviewShortcutPresses) {
      await key(projectButton!, value, options);
    }
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(selected(view.container)).toBe('PR 1');
  } finally {
    await view.cleanup();
  }
});
