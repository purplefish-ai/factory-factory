// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedIssue } from '@/client/lib/issue-normalization';
import { actFlushSync, waitForReact } from '@/test-utils/react-act';
import { IssueCard } from './issue-card';

const mocks = vi.hoisted(() => ({
  cardRender: vi.fn(),
  listForProjectInvalidateMock: vi.fn(),
  getSetDataMock: vi.fn(),
  createWorkspaceRequest: vi.fn(),
  createWorkspaceMutationOptions: undefined as Record<string, unknown> | undefined,
  seedCreatedWorkspaceDetailMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock('@phosphor-icons/react/dist/csr/ArrowSquareOut', () => ({
  ArrowSquareOutIcon: () => null,
}));
vi.mock('@phosphor-icons/react/dist/csr/DotOutline', () => ({ DotOutlineIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/Play', () => ({ PlayIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/User', () => ({ UserIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/X', () => ({ XIcon: () => null }));

vi.mock('@/client/data/workspace-cache-helpers', () => ({
  seedCreatedWorkspaceDetail: mocks.seedCreatedWorkspaceDetailMock,
}));

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastErrorMock,
  },
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({
      workspace: {
        get: { setData: mocks.getSetDataMock },
        listForProject: {
          invalidate: mocks.listForProjectInvalidateMock,
        },
      },
    }),
    userSettings: {
      get: {
        useQuery: () => ({
          data: { ratchetEnabled: false },
          isLoading: false,
        }),
      },
    },
    project: {
      getById: {
        useQuery: () => ({
          data: {
            githubOwner: 'acme',
            githubRepo: 'repo',
          },
          isLoading: false,
        }),
      },
    },
    workspace: {
      create: {
        // A real mutation, so a test settles the request instead of calling callbacks.
        useMutation: (options: Record<string, unknown>) => {
          mocks.createWorkspaceMutationOptions = options;
          return useMutation({
            ...options,
            mutationFn: (input: unknown) => mocks.createWorkspaceRequest(input),
          });
        },
      },
    },
  },
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) => {
    mocks.cardRender();
    return createElement('div', props, children);
  },
  CardContent: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
  CardHeader: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
  CardTitle: ({ children, ...props }: import('react').HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
}));

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  TooltipContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  TooltipTrigger: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectItem: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectTrigger: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  SelectValue: () => null,
}));

vi.mock('@/client/features/workspace', () => ({
  RatchetToggleButton: () => null,
}));

function renderCard(provider: NormalizedIssue['provider'] = 'github'): {
  container: HTMLDivElement;
  root: Root;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();
  const render = root.render.bind(root);
  root.render = (children) =>
    render(createElement(QueryClientProvider, { client: queryClient }, children));

  actFlushSync(() => {
    root.render(
      createElement(IssueCard, {
        projectId: 'project-1',
        issue: {
          id: 'github-42',
          provider,
          title: 'Fix login redirect',
          url:
            provider === 'github'
              ? 'https://github.com/acme/repo/issues/42'
              : 'https://linear.app/acme/issue/ENG-42',
          displayId: '#42',
          author: 'octocat',
          createdAt: '2026-03-14T12:00:00.000Z',
          githubIssueNumber: 42,
        },
      })
    );
  });

  return { container, root };
}

function openLaunchSheet(container: HTMLDivElement) {
  const startButton = Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.includes('Start')
  );

  if (!startButton) {
    throw new Error('Start button not found');
  }

  actFlushSync(() => {
    startButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** The open sheet's Start button, after the card's own. */
function startFromSheet() {
  const starts = [...document.body.querySelectorAll('button')].filter(
    (button) => button.textContent === 'Start'
  );
  expect(starts).toHaveLength(2);
  starts[1]?.click();
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });
  mocks.createWorkspaceMutationOptions = undefined;
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('IssueCard', () => {
  it('skips unchanged issues on board updates and shows edits', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const issue: NormalizedIssue = {
      id: 'github-42',
      provider: 'github',
      title: 'Fix login',
      displayId: '#42',
      url: 'https://github.com/acme/repo/issues/42',
      author: 'octocat',
      createdAt: '2026-03-14T12:00:00.000Z',
      githubIssueNumber: 42,
    };
    const render = (value: NormalizedIssue) =>
      actFlushSync(() => root.render(<IssueCard projectId="project-1" issue={value} />));
    render(issue);
    mocks.cardRender.mockClear();
    render(issue);
    // A provider refresh normalizes every issue into a new object.
    render({ ...issue });
    render({ ...issue, title: 'Updated title' });
    expect(container.textContent).toContain('Updated title');
    expect(mocks.cardRender).toHaveBeenCalledTimes(1);
    actFlushSync(() => root.unmount());
  });

  it('keeps the title clickable without a link underline on hover', () => {
    const { container, root } = renderCard();
    const title = container.querySelector('button[aria-label="Start Fix login redirect"]');

    expect(title?.classList.contains('hover:underline')).toBe(false);

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it.each(['github', 'linear'] as const)(
    'shows only the %s icon in the external link',
    (provider) => {
      const { container, root } = renderCard(provider);
      const external = container.querySelector('a')!;

      expect(external.textContent?.trim()).toBe('');
      expect(external.getAttribute('aria-label')).toBe('Open #42 externally');
      expect(external.getAttribute('target')).toBe('_blank');
      expect(external.querySelector('svg')?.getAttribute('viewBox')).toBe(
        provider === 'github' ? '0 0 256 256' : '0 0 24 24'
      );
      expect(external.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

      actFlushSync(() => root.unmount());
      container.remove();
    }
  );

  it('mounts the issue launch sheet only after starting an issue', () => {
    const { container, root } = renderCard();

    expect(mocks.createWorkspaceMutationOptions).toBeUndefined();

    openLaunchSheet(container);

    expect(mocks.createWorkspaceMutationOptions).toBeDefined();

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('keeps the external issue action separate from launch', () => {
    const { container, root } = renderCard();
    const external = container.querySelector('a')!;
    // Prevent jsdom navigation while exercising event bubbling.
    external.addEventListener('click', (event) => event.preventDefault());
    actFlushSync(() =>
      external.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    );
    expect(mocks.createWorkspaceMutationOptions).toBeUndefined();
    actFlushSync(() =>
      container
        .querySelector('[data-testid="issue-card"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    );
    expect(mocks.createWorkspaceMutationOptions).toBeDefined();
    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('opens the same launch sheet from the issue title', () => {
    const { container, root } = renderCard();
    const title = container.querySelector('[aria-label="Start Fix login redirect"]');
    expect(title).not.toBeNull();
    actFlushSync(() => title?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(mocks.createWorkspaceMutationOptions).toBeDefined();
    expect(
      container.querySelector('a[href="https://github.com/acme/repo/issues/42"]')
    ).not.toBeNull();
    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('invalidates the project workspace list after creating a workspace from an issue', async () => {
    const { container, root } = renderCard();
    mocks.createWorkspaceRequest.mockResolvedValue({ id: 'ws-1', projectId: 'project-1' });

    openLaunchSheet(container);
    await act(() => startFromSheet());

    await waitForReact(() =>
      expect(mocks.listForProjectInvalidateMock).toHaveBeenCalledWith({
        projectId: 'project-1',
      })
    );
    expect(mocks.seedCreatedWorkspaceDetailMock).toHaveBeenCalledWith(expect.anything(), {
      id: 'ws-1',
      projectId: 'project-1',
    });

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('shows a toast when creating a workspace from an issue fails', async () => {
    const { container, root } = renderCard();
    mocks.createWorkspaceRequest.mockRejectedValue(new Error('Workspace creation failed'));

    openLaunchSheet(container);
    await act(() => startFromSheet());

    await waitForReact(() =>
      expect(mocks.toastErrorMock).toHaveBeenCalledWith('Workspace creation failed')
    );

    actFlushSync(() => root.unmount());
    container.remove();
  });
});
