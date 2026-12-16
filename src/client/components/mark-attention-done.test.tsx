// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppShortcuts } from '@/client/layouts/app-shell/app-shortcuts';
import type { ServerWorkspace } from '@/client/layouts/app-shell/sidebar-workspace';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { MarkAttentionDone } from './mark-attention-done';

const mocks = vi.hoisted(() => ({
  dismiss: vi.fn(),
  undo: vi.fn(),
  toast: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({
      workspace: {
        get: { invalidate: mocks.invalidate },
        listForProject: { invalidate: mocks.invalidate },
      },
      client: { session: { undoAttentionDone: { mutate: mocks.undo } } },
    }),
    session: {
      markAttentionDone: { useMutation: () => ({ mutateAsync: mocks.dismiss, isPending: false }) },
    },
  },
}));
vi.mock('@/client/features/navigation', () => ({
  useActiveChatRef: () => ({ current: null }),
  useNavigationProjects: () => ({ selectedProjectId: 'p', selectedProjectSlug: 'slug' }),
  useNavigationWorkspaces: () => ({
    serverWorkspaces: [row('a'), row('b')],
    currentWorkspaceId: 'a',
  }),
}));
vi.mock('@/client/features/shortcuts/keyboard-shortcuts-dialog', () => ({
  KeyboardShortcutsDialog: () => null,
}));
vi.mock('@/client/layouts/app-shell/workspace-switcher', () => ({
  WorkspaceSwitcher: () => null,
}));

function row(id: string): ServerWorkspace {
  const timestamp = '2026-12-14T12:00:00Z';
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId: 'p',
      name: 'Audit',
      ratchetEnabled: false,
    }),
    kanbanColumn: 'WAITING',
    pendingRequestType: null,
    statusReason: {
      code: 'TURN_ACTION',
      label: 'Findings ready',
      tone: 'attention',
      needsUser: true,
    },
    sessionSummaries: [
      {
        sessionId: `chat-${id}`,
        name: null,
        workflow: null,
        model: null,
        persistedStatus: 'IDLE',
        runtimePhase: 'idle',
        processState: 'alive',
        activity: 'IDLE',
        updatedAt: timestamp,
        lastExit: null,
        inferredAction: {
          kind: 'decision',
          turnId: `turn-${id}`,
          text: 'Findings ready',
          sourceMessageId: `reply-${id}`,
          timestamp,
        },
      },
    ],
  };
}
function Path() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.dismiss.mockResolvedValue('token');
  mocks.undo.mockResolvedValue(true);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('acknowledges one decision without navigating and offers Undo after the row disappears', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const click = vi.fn();
  document.body.appendChild(container);
  document.body.addEventListener('click', click, { once: true });
  const render = (workspace: ServerWorkspace) =>
    root.render(
      <TooltipProvider>
        <MarkAttentionDone workspace={workspace} />
      </TooltipProvider>
    );
  const control = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Mark done"]');
  try {
    const workspace = row('a');
    await act(() => render(workspace));
    expect(control()).not.toBeNull();
    await act(async () => control()?.click());
    expect(click).not.toHaveBeenCalled();
    expect(mocks.dismiss).toHaveBeenCalledWith({
      sessionId: 'chat-a',
      turnId: 'turn-a',
      key: null,
    });
    expect(mocks.invalidate).toHaveBeenCalled();
    await act(() => render({ ...workspace, kanbanColumn: 'DONE', sessionSummaries: [] }));
    expect(control()).toBeNull();
    mocks.toast.mock.calls[0]?.[1].action.onClick();
    expect(mocks.undo).toHaveBeenCalledWith({ sessionId: 'chat-a', token: 'token' });
  } finally {
    await act(() => root.unmount());
    document.body.removeEventListener('click', click);
    container.remove();
  }
});

it('never dismisses a live request or a different chat from the header', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(() =>
    root.render(
      <TooltipProvider>
        <MarkAttentionDone workspace={row('a')} chat="chat-b" />
        <MarkAttentionDone workspace={{ ...row('a'), pendingRequestType: 'permission_request' }} />
      </TooltipProvider>
    )
  );
  expect(container.querySelector('button')).toBeNull();
  await act(() => root.unmount());
});

it('advances to the next decision on successful keyboard completion only', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(() =>
    root.render(
      <MemoryRouter>
        <AppShortcuts />
        <Path />
      </MemoryRouter>
    )
  );
  const press = async () => {
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', altKey: true, shiftKey: true })
      );
    });
  };
  try {
    mocks.dismiss.mockResolvedValueOnce(null);
    await press();
    expect(container.textContent).toBe('/');
    await press();
    expect(mocks.dismiss).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe(
      '/projects/slug/workspaces/b?session=chat-b&message=reply-b'
    );
  } finally {
    await act(() => root.unmount());
  }
});
