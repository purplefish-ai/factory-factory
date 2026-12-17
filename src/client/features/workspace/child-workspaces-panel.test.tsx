// @vitest-environment jsdom

import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ChildWorkspacesPanel } from './child-workspaces-panel';

const query = vi.hoisted(() => ({
  data: [] as unknown[] | undefined,
  error: null as Error | null,
  isLoading: false,
  isFetching: false,
  refetch: vi.fn(),
}));
const triggerReviews = vi.hoisted(() => vi.fn());
const projects = vi.hoisted(() => [
  { id: 'active', name: 'Active project', isArchived: false },
  { id: 'archived', name: 'Archived project', isArchived: true },
]);

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    project: {
      list: {
        useQuery: (filter?: { isArchived?: boolean }) => ({
          data: projects.filter(
            (project) =>
              filter?.isArchived === undefined || project.isArchived === filter.isArchived
          ),
        }),
      },
    },
    workspace: {
      listChildren: { useQuery: () => query },
      createChild: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
    userSettings: {
      get: {
        useQuery: () => ({
          data: {
            reviewerSessionProvider: 'CODEX',
            reviewerClaudeModel: null,
            reviewerCodexModel: 'gpt-5.1',
            postReviewToGitHub: true,
            maxConcurrentChildReviews: 3,
          },
        }),
      },
    },
    adversarialReview: {
      triggerForChildren: { useMutation: () => ({ mutate: triggerReviews, isPending: false }) },
    },
    useUtils: () => ({ workspace: { listChildren: { invalidate: vi.fn() } } }),
  },
}));

// Keep the project options visible without testing Radix's popover positioning.
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: React.ReactNode }) => (
    <div role="option" aria-selected={false} tabIndex={0}>
      {children}
    </div>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectValue: () => null,
}));

const roots: Root[] = [];

afterEach(() => {
  query.data = [];
  query.error = null;
  query.isFetching = false;
  vi.clearAllMocks();
  for (const root of roots.splice(0)) {
    root.unmount();
  }
  document.body.innerHTML = '';
});

function renderPanel(workspaceId: string) {
  return (
    <MemoryRouter>
      <TooltipProvider>
        <ChildWorkspacesPanel workspaceId={workspaceId} />
      </TooltipProvider>
    </MemoryRouter>
  );
}

it('offers active projects and excludes archived child-workspace targets', () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(renderPanel('parent-1')));
  const createButton = container.querySelector('button[aria-label="New child workspace"]');
  flushSync(() => createButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  const options = [...document.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent
  );
  expect(options).toContain('Active project');
  expect(options).not.toContain('Archived project');
});

it('shows a failed children query with Retry instead of a blank panel', () => {
  query.data = undefined;
  query.error = new Error('Offline');
  const container = document.createElement('div');
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(renderPanel('parent')));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Offline');
  const retry = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Retry'
  );
  expect(retry).toBeDefined();
  flushSync(() => retry?.click());
  expect(query.refetch).toHaveBeenCalledOnce();
});
it('keeps loaded children data visible when a background refresh fails', () => {
  query.error = new Error('Offline');
  const container = document.createElement('div');
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(renderPanel('parent')));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain('No child workspaces yet');
});

it('keeps an unresolved offline child query in Loading instead of a blank panel', () => {
  query.data = undefined;
  const container = document.createElement('div');
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(renderPanel('parent')));
  expect(container.textContent).toContain('Loading child workspaces…');
  expect(container.textContent).not.toContain('No child workspaces yet');
});

function child(overrides: Record<string, unknown> = {}) {
  return {
    id: 'child-1',
    name: 'api-refactor',
    status: 'READY',
    projectName: 'proj',
    projectSlug: 'proj',
    kanbanColumn: 'WORKING',
    agentStatus: { label: 'Waiting for you', isWorking: true, needsUser: false },
    prs: [
      { id: 'pr-1', number: 412, url: 'https://github.com/o/r/pull/412', state: 'OPEN' },
      { id: 'pr-2', number: 418, url: 'https://github.com/o/r/pull/418', state: 'OPEN' },
      { id: 'pr-3', number: 420, url: 'https://github.com/o/r/pull/420', state: 'MERGED' },
    ],
    reviews: {
      'pr-1': { state: 'running' },
      'pr-2': { state: 'queued', position: 2 },
    },
    ...overrides,
  };
}

function mount(workspaceId = 'parent-1') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  flushSync(() => root.render(renderPanel(workspaceId)));
  return container;
}

it('shows the child agent apart from each PR review, and a review tally', () => {
  query.data = [child()];
  const text = mount().textContent ?? '';

  expect(text).toContain('Agent working');
  expect(text).toContain('#412 reviewing');
  expect(text).toContain('#418 queued, 2nd in line');
  expect(text).toContain('reviews: 1 running, 1 queued');
});

it('asks before reviewing every open PR, then queues the batch for this parent', () => {
  query.data = [child(), child({ id: 'child-2', name: 'docs' })];
  mount();

  const button = document.querySelector('button[aria-label="Review children"]');
  expect(button).not.toBeNull();
  flushSync(() => button?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  const dialog = document.querySelector('[role="alertdialog"]')?.textContent ?? '';
  expect(dialog).toContain('Review 4 open PRs across 2 child workspaces?');
  expect(dialog).toContain('Codex · gpt-5.1');
  expect(dialog).toContain('3 at a time');
  expect(dialog).toContain('are posted to each PR');
  expect(triggerReviews).not.toHaveBeenCalled();

  const confirm = [...document.querySelectorAll('[role="alertdialog"] button')].find(
    (candidate) => candidate.textContent === 'Review'
  );
  flushSync(() => confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(triggerReviews).toHaveBeenCalledWith(
    { parentWorkspaceId: 'parent-1' },
    expect.any(Object)
  );
});

it('offers no review action when no child has an open PR', () => {
  query.data = [
    child({ prs: [{ id: 'pr-3', number: 420, url: 'u', state: 'MERGED' }], reviews: {} }),
  ];
  mount();
  expect(document.querySelector('button[aria-label="Review children"]')).toBeNull();
});
