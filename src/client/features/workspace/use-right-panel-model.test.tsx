// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import type { UseLogStreamResult } from './use-log-stream';
import { type RightPanelModel, useRightPanelModel } from './use-right-panel-model';
import { WorkspacePanelProvider } from './workspace-panel-context';

type RefetchInterval = (query: { state: { data?: { status?: string } } }) => number | false;

const mocks = vi.hoisted(() => ({
  mobile: false,
  workspaceData: undefined as
    | undefined
    | { periodicTaskId: string | null; creationSource: string; projectId?: string; mode?: string },
  unreadCounts: undefined as Record<string, number> | undefined,
  unreadProjectIds: [] as Array<string | undefined>,
  initStatus: { status: 'READY' } as { status: string } | undefined,
  initStatusCalls: [] as Array<{ input: unknown; options: { refetchInterval: unknown } }>,
  origin: { data: undefined as unknown, error: null },
  originCalls: [] as Array<{ input: unknown; options: unknown }>,
  logStreams: {} as Record<string, Partial<UseLogStreamResult>>,
  logStreamCalls: [] as Array<{ endpoint: string; workspaceId: string; isVisible: boolean }>,
  terminalOptions: null as null | { workspaceId?: string; enabled?: boolean },
}));

vi.mock('@/hooks/use-mobile', () => ({ MOBILE_BREAKPOINT: 768, useIsMobile: () => mocks.mobile }));

vi.mock('@/client/data/use-workspace-detail-query', () => ({
  useWorkspaceDetailQuery: () => ({ data: mocks.workspaceData }),
}));

vi.mock('@/client/features/inbox', () => ({
  useWorkspaceUnreadCounts: (projectId: string | undefined) => {
    mocks.unreadProjectIds.push(projectId);
    return { data: mocks.unreadCounts };
  },
}));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    workspace: {
      getInitStatus: {
        useQuery: (input: unknown, options: { refetchInterval: unknown }) => {
          mocks.initStatusCalls.push({ input, options });
          return { data: mocks.initStatus };
        },
      },
    },
    automation: {
      workspaceOrigin: {
        useQuery: (input: unknown, options: unknown) => {
          mocks.originCalls.push({ input, options });
          return mocks.origin;
        },
      },
    },
  },
}));

vi.mock('./use-log-stream', () => ({
  useLogStream: (endpoint: string, workspaceId: string, isVisible: boolean) => {
    mocks.logStreamCalls.push({ endpoint, workspaceId, isVisible });
    return {
      connected: false,
      hasDisconnected: false,
      output: '',
      ...mocks.logStreams[endpoint],
    };
  },
}));

vi.mock('./use-terminal-websocket', () => ({
  useTerminalWebSocket: (options: typeof mocks.terminalOptions) => {
    mocks.terminalOptions = options;
    return {
      connected: true,
      create: vi.fn(),
      sendInput: vi.fn(),
      resize: vi.fn(),
      destroy: vi.fn(),
      setActive: vi.fn(),
    };
  },
}));

let container: HTMLDivElement;
let root: Root;
let model: RightPanelModel;

function Probe({ workspaceId }: { workspaceId: string }) {
  model = useRightPanelModel(workspaceId);
  return null;
}

function render(workspaceId = 'workspace-1') {
  act(() =>
    root.render(
      <WorkspacePanelProvider workspaceId={workspaceId}>
        <Probe workspaceId={workspaceId} />
      </WorkspacePanelProvider>
    )
  );
}

const storedTopTab = (workspaceId = 'workspace-1') =>
  localStorage.getItem(`workspace-right-panel-tab-${workspaceId}`);

const eventOrigin = (run: { id: string; agentId: string } | null) => ({
  data: {
    origin: {
      projectId: 'project-1',
      workspaceId: 'workspace-1',
      runId: 'run-1',
      workspaceState: 'LIVE',
    },
    run,
  },
  error: null,
});

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  localStorage.clear();
  mocks.mobile = false;
  mocks.workspaceData = { periodicTaskId: null, creationSource: 'MANUAL' };
  mocks.unreadCounts = undefined;
  mocks.unreadProjectIds = [];
  mocks.initStatus = { status: 'READY' };
  mocks.initStatusCalls = [];
  mocks.origin = { data: undefined, error: null };
  mocks.originCalls = [];
  mocks.logStreams = {};
  mocks.logStreamCalls = [];
  mocks.terminalOptions = null;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('useRightPanelModel top tab', () => {
  it('stores the tab the user picks', () => {
    render();
    expect(model.activeTopTab).toBe('changes');
    act(() => model.onTopTabChange('inbox'));
    expect(model.activeTopTab).toBe('inbox');
    expect(storedTopTab()).toBe('inbox');
  });

  // An unavailable periodic task and a retired tab both read as Changes and are
  // left in storage until the user picks a tab.
  it.each(['periodic-task', 'auto-iteration'])(
    'falls back from unavailable persisted %s tab',
    (tab) => {
      localStorage.setItem('workspace-right-panel-tab-workspace-1', tab);
      render();
      expect(model.activeTopTab).toBe('changes');
      expect(storedTopTab()).toBe(tab);
    }
  );

  it('opens Changes for a former auto-iteration workspace after its data loads', () => {
    localStorage.setItem('workspace-right-panel-tab-workspace-1', 'auto-iteration');
    mocks.workspaceData = undefined;
    render();
    mocks.workspaceData = {
      mode: 'AUTO_ITERATION',
      periodicTaskId: null,
      creationSource: 'MANUAL',
    };
    render();
    expect(model.activeTopTab).toBe('changes');
    expect(model.hasRuns).toBe(false);
    expect(storedTopTab()).toBe('auto-iteration');
  });

  it('waits for workspace capabilities before rejecting a periodic-task preference', () => {
    localStorage.setItem('workspace-right-panel-tab-workspace-1', 'periodic-task');
    mocks.workspaceData = undefined;
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    expect(storedTopTab()).toBe('periodic-task');
    mocks.workspaceData = { periodicTaskId: 'task-1', creationSource: 'MANUAL' };
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    expect(model.periodicTaskId).toBe('task-1');
    // The workspace tool describes runs, independently of the automation trigger.
    expect(model.hasRuns).toBe(true);
    expect(storedTopTab()).toBe('periodic-task');
  });

  it('falls back when an open workspace loses its periodic task', () => {
    localStorage.setItem('workspace-right-panel-tab-workspace-1', 'periodic-task');
    mocks.workspaceData = { periodicTaskId: 'task-1', creationSource: 'MANUAL' };
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    mocks.workspaceData = { periodicTaskId: null, creationSource: 'MANUAL' };
    render();
    expect(model.activeTopTab).toBe('changes');
    expect(model.hasRuns).toBe(false);
    expect(storedTopTab()).toBe('periodic-task');
  });

  it('opens a scheduled-automation workspace on its automation until the user picks a tab', () => {
    mocks.workspaceData = undefined;
    render();
    expect(model.activeTopTab).toBe('changes');
    mocks.workspaceData = { periodicTaskId: 'task-1', creationSource: 'MANUAL' };
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    expect(storedTopTab()).toBeNull();
    act(() => model.onTopTabChange('changes'));
    expect(model.activeTopTab).toBe('changes');
    expect(storedTopTab()).toBe('changes');
  });

  it('opens an event-run workspace on the automation that started it', () => {
    mocks.workspaceData = {
      periodicTaskId: null,
      creationSource: 'EVENT_AGENT',
      projectId: 'project-1',
    };
    mocks.origin = eventOrigin({ id: 'run-1', agentId: 'event-agent' });
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    expect(model).toMatchObject({
      hasEventOrigin: true,
      hasRuns: true,
      periodicTaskId: null,
      projectId: 'project-1',
    });
    expect(mocks.originCalls.at(-1)).toEqual({
      input: { projectId: 'project-1', workspaceId: 'workspace-1' },
      options: expect.objectContaining({ enabled: true }),
    });
    expect(storedTopTab()).toBeNull();
  });

  it('falls back to Changes when an event-run workspace has no retained run', () => {
    localStorage.setItem('workspace-right-panel-tab-workspace-1', 'periodic-task');
    mocks.workspaceData = {
      periodicTaskId: null,
      creationSource: 'EVENT_AGENT',
      projectId: 'project-1',
    };
    mocks.origin = eventOrigin(null);
    render();
    expect(model.activeTopTab).toBe('changes');
    expect(model.hasEventOrigin).toBe(false);
    expect(model.hasRuns).toBe(false);
    expect(storedTopTab()).toBe('periodic-task');
  });

  it('keeps a scheduled workspace on its schedule without reading an event origin', () => {
    mocks.workspaceData = {
      periodicTaskId: 'task-1',
      creationSource: 'PERIODIC_TASK',
      projectId: 'project-1',
    };
    render();
    expect(model.activeTopTab).toBe('periodic-task');
    expect(model.hasEventOrigin).toBe(false);
    expect(model.periodicTaskId).toBe('task-1');
    expect(mocks.originCalls.length).toBeGreaterThan(0);
    for (const call of mocks.originCalls) {
      expect(call.options).toEqual(expect.objectContaining({ enabled: false }));
    }
  });

  it('preserves another workspace preference when switching from a periodic task', () => {
    localStorage.setItem('workspace-right-panel-tab-workspace-1', 'periodic-task');
    localStorage.setItem('workspace-right-panel-tab-workspace-2', 'agents');
    mocks.workspaceData = { periodicTaskId: 'task-1', creationSource: 'MANUAL' };
    render();
    mocks.workspaceData = { periodicTaskId: null, creationSource: 'MANUAL' };
    render('workspace-2');
    expect(model.activeTopTab).toBe('agents');
    expect(storedTopTab('workspace-2')).toBe('agents');
  });
});

describe('useRightPanelModel workspace facts', () => {
  it.each([
    ['parent', 'MANUAL', true],
    ['child', 'CHILD_WORKSPACE', false],
  ])('offers child workspaces only to a %s workspace', (_kind, creationSource, isParent) => {
    mocks.workspaceData = { periodicTaskId: null, creationSource };
    render();
    expect(model.isParentWorkspace).toBe(isParent);
  });

  it('keeps child workspaces ineligible while workspace data loads', () => {
    mocks.workspaceData = undefined;
    render();
    expect(model.isParentWorkspace).toBe(false);
  });

  it("reads this workspace's unread count from its project", () => {
    mocks.workspaceData = {
      periodicTaskId: null,
      creationSource: 'MANUAL',
      projectId: 'project-1',
    };
    mocks.unreadCounts = { 'workspace-1': 3, 'workspace-2': 7 };
    render();
    expect(model.unreadCount).toBe(3);
    expect(mocks.unreadProjectIds.at(-1)).toBe('project-1');
  });
});

describe('useRightPanelModel logs', () => {
  it('streams both logs, flushing output only for the one shown', () => {
    render();
    // The terminal is shown first.
    expect(mocks.logStreamCalls.slice(-2)).toEqual([
      { endpoint: '/dev-logs', workspaceId: 'workspace-1', isVisible: false },
      { endpoint: '/post-run-logs', workspaceId: 'workspace-1', isVisible: false },
    ]);
    act(() => model.onBottomTabChange('dev-logs'));
    expect(mocks.logStreamCalls.slice(-2).map((call) => call.isVisible)).toEqual([true, false]);
    act(() => model.onBottomTabChange('post-run-logs'));
    expect(mocks.logStreamCalls.slice(-2).map((call) => call.isVisible)).toEqual([false, true]);
  });

  it('passes each stream through and derives the source and group dots', () => {
    mocks.initStatus = { status: 'READY' };
    mocks.logStreams = {
      '/dev-logs': { connected: true, output: 'ready on :3000\n' },
      '/post-run-logs': { connected: false, hasDisconnected: true, output: 'Disconnected.\n' },
    };
    render();
    expect(model.devLogsOutput).toBe('ready on :3000\n');
    expect(model.postRunLogsOutput).toBe('Disconnected.\n');
    expect(model.logStatuses).toEqual({
      'setup-logs': 'success',
      'dev-logs': 'success',
      'post-run-logs': 'danger',
    });
    expect(model.logsGroupStatus).toBe('danger');

    mocks.initStatus = { status: 'PROVISIONING' };
    render();
    expect(model.logStatuses['setup-logs']).toBe('working');
    expect(model.logsGroupStatus).toBe('working');

    mocks.initStatus = undefined;
    render();
    expect(model.logStatuses['setup-logs']).toBe('working');
  });

  it('polls the init status until setup settles', () => {
    render();
    const { input, options } = mocks.initStatusCalls.at(-1)!;
    expect(input).toEqual({ id: 'workspace-1' });
    const refetchInterval = options.refetchInterval as RefetchInterval;
    for (const status of ['READY', 'FAILED', 'ARCHIVING', 'ARCHIVED']) {
      expect(refetchInterval({ state: { data: { status } } })).toBe(false);
    }
    for (const status of ['NEW', 'PROVISIONING', undefined]) {
      expect(refetchInterval({ state: { data: { status } } })).toBe(POLL_INTERVAL_MS.progress);
    }
    expect(refetchInterval({ state: {} })).toBe(POLL_INTERVAL_MS.progress);
  });

  it('remembers the last log source while the terminal is shown and reopens it', () => {
    render();
    // A new workspace opens on the terminal; its Logs tab starts on the setup log.
    expect(model.activeBottomTab).toBe('terminal');
    expect(model.lastLogsTab).toBe('setup-logs');
    act(() => model.onBottomTabChange('post-run-logs'));
    act(() => model.onBottomTabChange('terminal'));
    expect(model.activeBottomTab).toBe('terminal');
    expect(model.lastLogsTab).toBe('post-run-logs');
    act(() => model.onOpenLogs());
    expect(model.activeBottomTab).toBe('post-run-logs');
  });
});

describe('useRightPanelModel terminal', () => {
  it('connects at once on desktop and shows the terminal only on its tab', () => {
    render();
    expect(mocks.terminalOptions).toMatchObject({ workspaceId: 'workspace-1', enabled: true });
    expect(model.activeBottomTab).toBe('terminal');
    expect(model.isTerminalVisible).toBe(true);
    act(() => model.onBottomTabChange('dev-logs'));
    expect(model.isTerminalVisible).toBe(false);
    expect(mocks.terminalOptions?.enabled).toBe(true);
  });

  it('opens the mobile terminal socket only once the bottom pane is shown, then keeps it', () => {
    mocks.mobile = true;
    render();
    expect(model.isMobile).toBe(true);
    expect(model.mobilePanel).toBe('top');
    expect(mocks.terminalOptions?.enabled).toBe(false);

    act(() => model.onBottomTabChange('terminal'));
    expect(model.mobilePanel).toBe('bottom');
    expect(model.isTerminalVisible).toBe(true);
    expect(mocks.terminalOptions?.enabled).toBe(true);

    act(() => model.onTopTabChange('changes'));
    expect(model.mobilePanel).toBe('top');
    // The terminal is hidden, but the socket stays open like the mounted pane did.
    expect(model.isTerminalVisible).toBe(false);
    expect(mocks.terminalOptions?.enabled).toBe(true);
  });
});
