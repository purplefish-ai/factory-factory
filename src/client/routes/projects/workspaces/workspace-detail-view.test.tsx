// @vitest-environment jsdom

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubagentSelection } from '@/client/features/subagents';
import type { ArchiveWorkspaceDialogProps } from '@/client/features/workspace/archive-workspace-dialog';
import { WorkspaceDetailView, type WorkspaceDetailViewProps } from './workspace-detail-view';

const archiveDialogMock = vi.hoisted(() =>
  vi.fn((props: ArchiveWorkspaceDialogProps) =>
    createElement('div', {
      'data-testid': 'archive-dialog',
      'data-active-child-count': props.childCount.activeChildCount,
      'data-child-count-status': props.childCount.childCountStatus,
    })
  )
);

const rightPanelMock = vi.hoisted(() =>
  vi.fn(
    (props: {
      isTakingScreenshots: boolean;
      onTakeScreenshots: () => Promise<void>;
      selectedSessionId: string | null;
      selectedSessionName: string | null;
      selectedSessionReady: boolean;
      onOpenSubagent?: (selection: SubagentSelection) => void;
    }) =>
      createElement('div', null, [
        createElement(
          'button',
          {
            key: 'screenshots',
            'data-testid': 'take-screenshots',
            'data-loading': String(Boolean(props.isTakingScreenshots)),
            onClick: () => {
              void props.onTakeScreenshots();
            },
            type: 'button',
          },
          'Take screenshots'
        ),
        createElement(
          'button',
          {
            key: 'subagent',
            'data-testid': 'open-subagent',
            onClick: () =>
              props.onOpenSubagent?.({
                parentSessionId: 'session-1',
                parentSessionName: props.selectedSessionName ?? 'Wrong fallback',
                subagent: {
                  id: 'child-1',
                  name: 'Security review',
                  status: 'running',
                  createdAt: '2026-08-08T11:50:00.000Z',
                  updatedAt: '2026-08-08T11:59:00.000Z',
                  completedAt: null,
                  latestActivity: 'Checking authentication boundaries',
                  resultPreview: null,
                },
              }),
            type: 'button',
          },
          'Open sub-agent'
        ),
        createElement(
          'button',
          {
            key: 'subagent-2',
            'data-testid': 'open-subagent-2',
            onClick: () =>
              props.onOpenSubagent?.({
                parentSessionId: 'session-1',
                parentSessionName: props.selectedSessionName ?? 'Wrong fallback',
                subagent: {
                  id: 'child-2',
                  name: 'Test review',
                  status: 'running',
                  createdAt: '2026-08-08T11:51:00.000Z',
                  updatedAt: '2026-08-08T11:59:00.000Z',
                  completedAt: null,
                  latestActivity: 'Checking test coverage',
                  resultPreview: null,
                },
              }),
            type: 'button',
          },
          'Open second sub-agent'
        ),
      ])
  )
);

const workspaceContentViewMock = vi.hoisted(() => vi.fn());
const retrySetup = vi.hoisted(() => vi.fn());
const retryWorkspace = vi.hoisted(() => vi.fn());
const retryAvailabilityObserved = vi.hoisted(() => vi.fn());
const useIsMobileMock = vi.hoisted(() => vi.fn(() => false));

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: useIsMobileMock,
}));

vi.mock('@/client/components/loading', () => ({
  Loading: ({ message }: { message: string }) => createElement('div', null, message),
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: import('react').ButtonHTMLAttributes<HTMLButtonElement>) =>
    createElement('button', props, children),
}));

vi.mock('@/components/ui/resizable', () => ({
  ResizableHandle: () => createElement('div', null),
  ResizablePanel: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  ResizablePanelGroup: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
}));

vi.mock('@/components/ui/sheet', () => ({
  Sheet: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SheetContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SheetDescription: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  SheetHeader: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SheetTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}));

vi.mock('@/client/features/workspace', () => ({
  ArchiveWorkspaceDialog: archiveDialogMock,
}));

vi.mock('@/client/features/workspace/right-panel', () => ({ RightPanel: rightPanelMock }));

vi.mock('@/client/features/workspace/workspace-content-view', () => ({
  WorkspaceContentView: (props: {
    children: ReactNode;
    emptyState?: ReactNode;
    sessions?: unknown[];
    selectedSessionId: string | null;
  }) => {
    workspaceContentViewMock(props);
    return createElement(
      'main',
      null,
      props.sessions?.length === 0 ? (props.emptyState ?? 'Start a session') : props.children
    );
  },
}));

vi.mock('./use-retry-workspace-init', () => ({
  useRetryWorkspaceInit: (workspaceId: string, availability: unknown) => {
    retryWorkspace(workspaceId);
    retryAvailabilityObserved(availability);
    return { retry: retrySetup, retryInit: { isPending: false } };
  },
}));

function createInitStatus(
  showDismiss: boolean
): NonNullable<WorkspaceDetailViewProps['workspaceState']['workspaceInitStatus']> {
  return {
    retryAvailability: { status: 'AVAILABLE' },
    status: 'READY',
    archiveIncomplete: false,
    initErrorMessage: 'Setup failed',
    initOutput: null,
    initStartedAt: null,
    initCompletedAt: null,
    phase: 'READY_WITH_WARNING',
    chatBanner: {
      kind: 'warning',
      message: 'Setup failed',
      showRetry: true,
      showPlay: false,
      showDismiss,
    },
    hasWorktreePath: true,
    initQueuePosition: null,
    initPending: false,
  };
}

function createViewProps(
  activeChildCount: number,
  childCountStatus: 'loading' | 'error' | 'ready' = 'ready'
): WorkspaceDetailViewProps {
  return {
    workspaceState: {
      workspaceError: null,
      isFetchingWorkspace: false,
      refetchWorkspace: vi.fn(),
      workspace: {
        id: 'workspace-1',
      } as WorkspaceDetailViewProps['workspaceState']['workspace'],
      workspaceId: 'workspace-1',
      handleBackToWorkspaces: vi.fn(),
      isScriptFailed: false,
      workspaceInitStatus: undefined,
      setupWarningDismissed: false,
      dismissSetupWarning: vi.fn(),
    },
    header: {
      archivePending: false,
      handleQuickAction: vi.fn(),
      isCreatingSession: false,
    },
    sessionTabs: {
      sessions: [
        {
          id: 'session-1',
          name: null,
          status: 'IDLE',
          workflow: 'feature',
          createdAt: new Date('2026-08-08T11:00:00.000Z'),
        },
        {
          id: 'session-2',
          name: 'Named session',
          status: 'IDLE',
          workflow: 'feature',
          createdAt: new Date('2026-08-08T11:05:00.000Z'),
        },
      ] as WorkspaceDetailViewProps['sessionTabs']['sessions'],
      selectedDbSessionId: 'session-1',
      selectedSessionReady: true,
      sessionSummariesById: new Map(),
      isDeletingSession: false,
      handleSelectSession: vi.fn(),
      handleNewChat: vi.fn(),
      handleCloseChatSession: vi.fn(),
      handleRestartSession: vi.fn(),
      isRestartingSession: false,
      handleOpenSubagentTab: vi.fn(),
      maxSessions: 5,
      hasWorktreePath: true,
    },
    chatTabActive: true,
    chat: createElement('section', { 'data-testid': 'parent-chat' }, 'Chat'),
    resumeQueuedMessages: vi.fn(),
    rightPanelVisible: false,
    setRightPanelVisible: vi.fn(),
    archiveDialog: {
      open: true,
      setOpen: vi.fn(),
      childCount: { activeChildCount, childCountStatus, retryChildCount: vi.fn() },
      archiveIncomplete: false,
      onConfirm: vi.fn(),
    },
  };
}

function renderView(props: WorkspaceDetailViewProps): { container: HTMLDivElement; root: Root } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  void act(() => {
    root.render(createElement(WorkspaceDetailView, props));
  });

  return { container, root };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });
  useIsMobileMock.mockReturnValue(false);
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('WorkspaceDetailView', () => {
  it('passes active child count to the archive dialog', () => {
    const { container, root } = renderView(createViewProps(2));

    expect(archiveDialogMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ childCount: expect.objectContaining({ activeChildCount: 2 }) })
    );
    expect(
      container
        .querySelector('[data-testid="archive-dialog"]')
        ?.getAttribute('data-active-child-count')
    ).toBe('2');

    act(() => root.unmount());
  });

  it('tells the archive dialog when the child count is not known yet', () => {
    const { container, root } = renderView(createViewProps(0, 'loading'));
    expect(
      container
        .querySelector('[data-testid="archive-dialog"]')
        ?.getAttribute('data-child-count-status')
    ).toBe('loading');
    act(() => root.unmount());
  });

  it('passes an incomplete archive to the archive dialog', () => {
    const props = createViewProps(0);
    props.archiveDialog.archiveIncomplete = true;
    const { root } = renderView(props);

    expect(archiveDialogMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ archiveIncomplete: true })
    );

    act(() => root.unmount());
  });

  it.each([
    ['there is no session', true, null, true],
    ['sessions are loading in chat', true, undefined, false],
    ['a file tab is active', false, 'session-1', true],
    ['the chat transcript is visible', true, 'session-1', false],
  ] as const)(
    'shows setup progress outside chat when %s',
    (_label, chatTabActive, sessionId, visible) => {
      const props = createViewProps(0);
      props.chatTabActive = chatTabActive;
      props.sessionTabs.selectedDbSessionId = sessionId ?? null;
      if (sessionId === undefined) {
        props.sessionTabs.sessions = undefined;
      }
      if (sessionId === null) {
        props.sessionTabs.sessions = [];
      }
      props.workspaceState.workspaceInitStatus = {
        ...createInitStatus(false),
        status: 'PROVISIONING',
        phase: 'RUNNING_INIT_SCRIPT',
        chatBanner: {
          kind: 'info',
          message: 'Running init script...',
          showRetry: false,
          showPlay: false,
          showDismiss: false,
        },
      };

      const { container, root } = renderView(props);
      try {
        const progress = Array.from(container.querySelectorAll('[role="status"]')).some((element) =>
          element.textContent?.includes('Running init script...')
        );
        expect(progress).toBe(visible);
      } finally {
        act(() => root.unmount());
      }
    }
  );

  it('does not render the script warning before dismissal state hydrates', () => {
    const props = createViewProps(0);
    props.workspaceState.isScriptFailed = true;
    props.workspaceState.workspaceInitStatus = createInitStatus(true);
    props.workspaceState.setupWarningDismissed = null;

    const { container, root } = renderView(props);

    expect(container.textContent).not.toContain('Init script failed');

    act(() => root.unmount());
  });

  it('keeps non-dismissible script warnings visible during dismissal hydration', () => {
    const props = createViewProps(0);
    props.workspaceState.isScriptFailed = true;
    props.workspaceState.workspaceInitStatus = createInitStatus(false);
    props.workspaceState.setupWarningDismissed = null;

    const { container, root } = renderView(props);

    expect(container.textContent).toContain('Init script failed');

    act(() => root.unmount());
  });

  it.each([false, true])(
    'exposes manual dispatch only when required (showPlay: %s)',
    async (showPlay) => {
      const props = createViewProps(0);
      const initStatus = createInitStatus(!showPlay);
      initStatus.status = showPlay ? 'FAILED' : 'READY';
      initStatus.chatBanner!.showPlay = showPlay;
      props.workspaceState.isScriptFailed = true;
      props.workspaceState.workspaceInitStatus = initStatus;
      props.resumeQueuedMessages = vi.fn();
      const { container, root } = renderView(props);
      try {
        const dispatch = Array.from(container.querySelectorAll('button')).find((button) =>
          button.textContent?.includes('Dispatch queued messages')
        );
        if (showPlay) {
          expect(dispatch).toBeDefined();
          await act(async () => dispatch!.click());
          expect(props.resumeQueuedMessages).toHaveBeenCalledOnce();
        } else {
          expect(dispatch).toBeUndefined();
        }
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it('clears screenshot loading when session creation fails', async () => {
    let rejectSessionCreation: ((error: Error) => void) | undefined;
    const props = createViewProps(0);
    props.rightPanelVisible = true;
    props.header.handleQuickAction = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSessionCreation = reject;
        })
    );

    const { container, root } = renderView(props);
    const takeScreenshotsButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="take-screenshots"]'
    );

    expect(takeScreenshotsButton?.dataset.loading).toBe('false');

    await act(() => {
      takeScreenshotsButton?.click();
    });
    expect(takeScreenshotsButton?.dataset.loading).toBe('true');

    await act(async () => {
      rejectSessionCreation?.(new Error('Session creation failed'));
      await Promise.resolve();
    });

    expect(takeScreenshotsButton?.dataset.loading).toBe('false');

    act(() => root.unmount());
  });

  it('opens a sub-agent tab without replacing or selecting the parent chat', () => {
    const props = createViewProps(0);
    props.rightPanelVisible = true;
    const { container, root } = renderView(props);
    const parentChat = container.querySelector('[data-testid="parent-chat"]');

    void act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="open-subagent"]')?.click();
    });

    expect(props.sessionTabs.handleOpenSubagentTab).toHaveBeenCalledOnce();
    expect(props.sessionTabs.handleOpenSubagentTab).toHaveBeenCalledWith(
      expect.objectContaining({
        parentSessionId: 'session-1',
        parentSessionName: 'Session 1',
        subagent: expect.objectContaining({ id: 'child-1', name: 'Security review' }),
      })
    );
    expect(container.querySelector('[data-testid="parent-chat"]')).toBe(parentChat);
    expect(props.sessionTabs.handleSelectSession).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it('closes the mobile right-panel sheet after opening a sub-agent', () => {
    useIsMobileMock.mockReturnValue(true);
    const props = createViewProps(0);
    props.rightPanelVisible = true;
    const { container, root } = renderView(props);

    void act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="open-subagent"]')?.click();
    });

    expect(props.sessionTabs.handleOpenSubagentTab).toHaveBeenCalledOnce();
    expect(props.setRightPanelVisible).toHaveBeenCalledWith(false);

    void act(() => root.unmount());
  });

  it('ignores a sub-agent selection owned by another parent session', () => {
    const props = createViewProps(0);
    props.rightPanelVisible = true;
    const { root } = renderView(props);
    const onOpenSubagent = rightPanelMock.mock.calls.at(-1)?.[0].onOpenSubagent;

    void act(() => {
      onOpenSubagent?.({
        parentSessionId: 'session-2',
        parentSessionName: 'Named session',
        subagent: {
          id: 'foreign-child',
          name: 'Foreign review',
          status: 'running',
          createdAt: null,
          updatedAt: null,
          completedAt: null,
          latestActivity: null,
          resultPreview: null,
        },
      });
    });
    expect(props.sessionTabs.handleOpenSubagentTab).not.toHaveBeenCalled();
    act(() => root.unmount());
  });
});

describe('workspace load failures', () => {
  function withError(
    workspace: WorkspaceDetailViewProps['workspaceState']['workspace'] | undefined,
    error: { message: string; data?: { code: string } }
  ) {
    const props = createViewProps(0);
    props.workspaceState.workspace = workspace;
    props.workspaceState.workspaceError = Object.assign(new Error(error.message), {
      data: error.data,
    });
    return props;
  }

  it('says not found only for a NOT_FOUND answer', () => {
    const props = withError(undefined, {
      message: 'Workspace not found: workspace-1',
      data: { code: 'NOT_FOUND' },
    });
    const { container, root } = renderView(props);

    expect(container.textContent).toContain('Workspace not found');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    act(() => root.unmount());
  });

  it('offers Retry, not "not found", when the load fails without data', () => {
    const props = withError(undefined, {
      message: 'Database is locked',
      data: { code: 'INTERNAL_SERVER_ERROR' },
    });
    const { container, root } = renderView(props);

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't load workspace");
    expect(alert?.textContent).toContain('Database is locked');
    expect(container.textContent).not.toContain('Workspace not found');
    act(() => alert?.querySelector('button')?.click());
    expect(props.workspaceState.refetchWorkspace).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it('keeps the cached workspace on screen when a refetch fails', () => {
    const props = withError(createViewProps(0).workspaceState.workspace, {
      message: 'Failed to fetch',
    });
    const { container, root } = renderView(props);

    expect(container.querySelector('[data-testid="archive-dialog"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Couldn't refresh workspace");
    act(() => root.unmount());
  });
});

describe('sessionless setup recovery', () => {
  it('shows setup failure and retries the same workspace without a session', () => {
    const props = createViewProps(0);
    props.sessionTabs.sessions = [];
    props.sessionTabs.hasWorktreePath = false;
    props.workspaceState.workspaceInitStatus = {
      ...createInitStatus(false),
      status: 'FAILED',
      phase: 'BLOCKED_FAILED',
      hasWorktreePath: false,
      initErrorMessage: 'Worktree could not be created',
      chatBanner: {
        kind: 'error',
        message: 'Worktree could not be created',
        showRetry: true,
        showPlay: false,
        showDismiss: false,
      },
    };
    const { container, root } = renderView(props);
    try {
      expect(container.textContent).toContain('Worktree could not be created');
      expect(container.textContent).not.toContain('Workspace is initializing');
      const retry = [...container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Retry setup')
      );
      expect(retry).toBeDefined();
      act(() => retry?.click());
      expect(retrySetup).toHaveBeenCalledOnce();
      expect(retryWorkspace).toHaveBeenCalledWith('workspace-1');
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps the normal sessionless prompt when setup is ready', () => {
    const props = createViewProps(0);
    props.sessionTabs.sessions = [];
    const { container, root } = renderView(props);
    try {
      expect(container.textContent).toContain('Start a session');
      expect(container.textContent).not.toContain('Retry setup');
    } finally {
      act(() => root.unmount());
    }
  });
});

it.each([
  [false, 'blocked', 'warning'],
  [true, 'blocked', 'warning'],
  [false, 'unknown', 'warning'],
  [true, 'unknown', 'warning'],
  [false, 'blocked', 'sessionless'],
  [true, 'blocked', 'sessionless'],
  [false, 'unknown', 'sessionless'],
  [true, 'unknown', 'sessionless'],
] as const)('composes unavailable retry through mobile=%s %s %s', (mobile, state, surface) => {
  useIsMobileMock.mockReturnValue(mobile);
  const props = createViewProps(0);
  const status = createInitStatus(false);
  const blocked = {
    status: 'BLOCKED' as const,
    reason: 'INITIAL_PENDING' as const,
    explanation: 'The event initial task is still pending.',
  };
  if (state === 'blocked') {
    status.retryAvailability = blocked;
  } else {
    Reflect.deleteProperty(status, 'retryAvailability');
  }
  props.workspaceState.workspaceInitStatus = status;
  props.workspaceState.isScriptFailed = surface === 'warning';
  if (surface === 'sessionless') {
    props.sessionTabs.sessions = [];
    props.sessionTabs.hasWorktreePath = false;
    status.status = 'FAILED';
    status.phase = 'BLOCKED_FAILED';
    status.hasWorktreePath = false;
    status.chatBanner!.kind = 'error';
  }
  const { container, root } = renderView(props);
  try {
    const button = [...container.querySelectorAll('button')].find((node) =>
      /Retry/.test(node.textContent ?? '')
    );
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(true);
    expect(container.textContent).toContain(
      state === 'blocked' ? blocked.explanation : 'Checking setup retry availability'
    );
    expect(retryAvailabilityObserved).toHaveBeenCalledWith(
      state === 'blocked' ? blocked : undefined
    );
    act(() => button?.click());
    expect(retrySetup).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
