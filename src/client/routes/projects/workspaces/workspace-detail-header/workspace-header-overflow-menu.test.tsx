// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent, within } from 'storybook/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { WorkspaceHeaderWorkspace } from './types';
import { WorkspaceHeaderOverflowMenu } from './workspace-header-overflow-menu';

const mocks = vi.hoisted(() => ({
  rename: vi.fn(),
  pending: false,
  get: vi.fn(),
  list: vi.fn(),
  error: vi.fn(),
  onError: null as null | ((error: Error) => void),
  onSuccess: null as null | ((result: unknown, input: { id: string }) => Promise<unknown>),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.error } }));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({
      workspace: { get: { invalidate: mocks.get }, listForProject: { invalidate: mocks.list } },
    }),
    workspace: {
      rename: {
        useMutation: (options: {
          onError: (error: Error) => void;
          onSuccess: (result: unknown, input: { id: string }) => Promise<unknown>;
        }) => {
          mocks.onError = options.onError;
          mocks.onSuccess = options.onSuccess;
          // Like React Query, mutateAsync settles after onSuccess.
          return {
            mutateAsync: async (input: { id: string }) => {
              let result: unknown;
              try {
                result = await mocks.rename(input);
              } catch (error) {
                // Like React Query, options-level onError runs before the rejection.
                mocks.onError?.(error instanceof Error ? error : new Error(String(error)));
                throw error;
              }
              await mocks.onSuccess?.(result, input);
              return result;
            },
            isPending: mocks.pending,
          };
        },
      },
    },
  },
}));
vi.mock('./workspace-provider-settings', () => ({ WorkspaceProviderSettings: () => null }));
vi.mock('./workspace-branch-link', () => ({ WorkspaceBranchLink: () => null }));
vi.mock('./open-dev-app-action', () => ({ OpenDevAppAction: () => null }));
vi.mock('./archive-action-button', () => ({ ArchiveActionButton: () => null }));
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        // jsdom does no layout.
      }
      unobserve() {
        // jsdom does no layout.
      }
      disconnect() {
        // jsdom does no layout.
      }
    }
  );
  mocks.rename.mockReset().mockResolvedValue({ id: 'w', projectId: 'p' });
  mocks.pending = false;
  mocks.get.mockReset().mockResolvedValue(undefined);
  mocks.list.mockReset().mockResolvedValue(undefined);
  mocks.error.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());
it.each(['READY', 'ARCHIVING', 'ARCHIVED'] as const)(
  'offers overflow rename only for a live workspace: %s',
  async (status) => {
    const workspace: Partial<WorkspaceHeaderWorkspace> = {
      id: 'w',
      projectId: 'p',
      name: 'Workspace',
      status,
      description: null,
      initialPrompt: null,
    };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(
          <TooltipProvider>
            <WorkspaceHeaderOverflowMenu
              workspace={workspace as WorkspaceHeaderWorkspace}
              workspaceId="w"
              availableIdes={[]}
              preferredIde="vscode"
              openInIde={{ mutate: vi.fn(), isPending: false }}
              archivePending={false}
              onArchiveRequest={vi.fn()}
              isArchived={status !== 'READY'}
            />
          </TooltipProvider>
        )
      );
      const trigger = container.querySelector('button[aria-label="More actions"]');
      expect(trigger).not.toBeNull();
      await act(() => {
        trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      const items = [...document.querySelectorAll('[role="menuitem"]')].map(
        (item) => item.textContent
      );
      expect(items).toContain('View details');
      expect(items).toContain('Provider settings');
      expect(items.includes('Rename workspace')).toBe(status === 'READY');
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  }
);

it('closes an active rename dialog when the workspace becomes archived', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (isArchived: boolean) => (
    <TooltipProvider>
      <WorkspaceHeaderOverflowMenu
        workspace={
          {
            id: 'w',
            projectId: 'p',
            name: 'Workspace',
            status: isArchived ? 'ARCHIVED' : 'READY',
          } as WorkspaceHeaderWorkspace
        }
        workspaceId="w"
        availableIdes={[]}
        preferredIde="vscode"
        openInIde={{ mutate: vi.fn(), isPending: false }}
        archivePending={false}
        onArchiveRequest={vi.fn()}
        isArchived={isArchived}
      />
    </TooltipProvider>
  );
  try {
    await act(() => root.render(render(false)));
    await act(() => {
      container
        .querySelector('button[aria-label="More actions"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Rename workspace'
    );
    await act(() => rename!.click());
    await vi.waitFor(() =>
      expect(document.querySelector('input[placeholder="Workspace name"]')).not.toBeNull()
    );
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(() => root.render(render(true)));
    expect(document.querySelector('input[placeholder="Workspace name"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});

it('keeps the IDE action when inline controls are visible', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const workspace = {
    id: 'w',
    projectId: 'p',
    name: 'Workspace',
    status: 'READY',
    worktreePath: '/workspaces/w',
  };
  const openInIde = vi.fn();
  try {
    await act(() =>
      root.render(
        <TooltipProvider>
          <header>
            <div data-header-inline="ide" data-testid="ide" />
            <div data-header-inline="create-pr" data-testid="create-pr" />
            <WorkspaceHeaderOverflowMenu
              workspace={workspace as WorkspaceHeaderWorkspace}
              workspaceId="w"
              availableIdes={[{ id: 'cursor', name: 'Cursor' }]}
              preferredIde="cursor"
              openInIde={{ mutate: openInIde, isPending: false }}
              archivePending={false}
              onArchiveRequest={vi.fn()}
              isArchived={false}
              statusContent={(isInline) => (
                <>
                  {!isInline('create-pr') && (
                    <div role="menuitem" tabIndex={-1}>
                      Create PR
                    </div>
                  )}
                  {!isInline('issue') && (
                    <div role="menuitem" tabIndex={-1}>
                      #12
                    </div>
                  )}
                </>
              )}
            />
          </header>
        </TooltipProvider>
      )
    );
    // jsdom has no layout: mark the IDE and Create PR wrappers as rendered.
    for (const id of ['ide', 'create-pr']) {
      const element = container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      element.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    }
    await act(() => {
      container
        .querySelector('button[aria-label="More actions"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent
    );
    expect(items).toContain('Open in Cursor');
    expect(items).not.toContain('Create PR');
    expect(items).toContain('#12');
    expect(items).toContain('Provider settings');
    await act(async () =>
      userEvent.click(within(document.body).getByRole('menuitem', { name: 'Open in Cursor' }))
    );
    expect(openInIde).toHaveBeenCalledWith({ id: 'w' });
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});

it.each([false, true])(
  'saves the trimmed rename and refreshes both caches (failure=%s)',
  async (fails) => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    if (fails) {
      mocks.rename.mockRejectedValue(new Error('Offline'));
    }
    try {
      await act(() =>
        root.render(
          <TooltipProvider>
            <WorkspaceHeaderOverflowMenu
              workspace={
                {
                  id: 'w',
                  projectId: 'p',
                  name: 'Workspace',
                  status: 'READY',
                } as WorkspaceHeaderWorkspace
              }
              workspaceId="w"
              availableIdes={[]}
              preferredIde="vscode"
              openInIde={{ mutate: vi.fn(), isPending: false }}
              archivePending={false}
              onArchiveRequest={vi.fn()}
              isArchived={false}
            />
          </TooltipProvider>
        )
      );
      await act(() => {
        container
          .querySelector('[aria-label="More actions"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await act(() => {
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          .find((item) => item.textContent === 'Rename workspace')!
          .click();
      });
      const input = await vi.waitFor(() => {
        const field = document.querySelector<HTMLInputElement>(
          'input[placeholder="Workspace name"]'
        );
        expect(field).not.toBeNull();
        return field!;
      });
      expect(document.querySelector('[role="menu"]')).toBeNull();
      await act(async () => {
        await userEvent.clear(input);
        await userEvent.type(input, '  New name  ');
      });
      await act(async () =>
        userEvent.click(within(document.body).getByRole('button', { name: 'Rename' }))
      );
      expect(mocks.rename).toHaveBeenCalledWith({ id: 'w', name: 'New name' });
      if (fails) {
        expect(mocks.error).toHaveBeenCalledWith("Couldn't rename workspace.", {
          description: 'Offline',
        });
        expect(mocks.error).toHaveBeenCalledTimes(1);
        expect(document.querySelector('input[placeholder="Workspace name"]')).not.toBeNull();
        expect(mocks.get).not.toHaveBeenCalled();
        expect(mocks.list).not.toHaveBeenCalled();
      } else {
        expect(document.querySelector('input[placeholder="Workspace name"]')).toBeNull();
        expect(mocks.get).toHaveBeenCalledWith({ id: 'w' });
        // The shared rename hook refreshes the workspace's project list.
        expect(mocks.list).toHaveBeenCalledWith({ projectId: 'p' });
      }
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  }
);

it('keeps the rename dialog open while a rename is in flight', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  mocks.pending = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <TooltipProvider>
          <WorkspaceHeaderOverflowMenu
            workspace={
              {
                id: 'w',
                projectId: 'p',
                name: 'Workspace',
                status: 'READY',
              } as WorkspaceHeaderWorkspace
            }
            workspaceId="w"
            availableIdes={[]}
            preferredIde="vscode"
            openInIde={{ mutate: vi.fn(), isPending: false }}
            archivePending={false}
            onArchiveRequest={vi.fn()}
            isArchived={false}
          />
        </TooltipProvider>
      )
    );
    await act(() => {
      container
        .querySelector('[aria-label="More actions"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await act(() => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === 'Rename workspace')!
        .click();
    });
    const input = await vi.waitFor(() => {
      const field = document.querySelector<HTMLInputElement>('input[placeholder="Workspace name"]');
      expect(field).not.toBeNull();
      return field!;
    });
    expect(within(document.body).getByRole('button', { name: 'Cancel' })).toHaveProperty(
      'disabled',
      true
    );
    await act(async () => userEvent.type(input, '{Escape}'));
    expect(document.querySelector('input[placeholder="Workspace name"]')).not.toBeNull();
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});
