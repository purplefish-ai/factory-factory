// @vitest-environment jsdom

import { act, createElement, Profiler, type ReactNode, useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { TerminalOutputStream } from '@/client/lib/terminal-output-stream';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RightPanel } from './right-panel';
import { useWorkspacePanel, WorkspacePanelProvider } from './workspace-panel-context';

const mocks = vi.hoisted(() => ({
  topPanelProps: vi.fn(),
  mobile: false,
  terminalOptions: null as null | {
    enabled?: boolean;
    onOutput?: (terminalId: string, data: string) => void;
    onCreated?: (id: string, requestId?: string, output?: string) => void;
    onTerminalList?: (
      terminals: Array<{ id: string; createdAt: string; outputBuffer?: string }>
    ) => void;
  },
  selectTerminal: vi.fn(),
  createTerminal: vi.fn(),
  destroyTerminal: vi.fn(),
  workspaceData: undefined as
    | undefined
    | { periodicTaskId: string | null; creationSource: string; projectId?: string },
  origin: { data: undefined as unknown, error: null },
}));

vi.mock('@/client/hooks/use-workspace-detail-query', () => ({
  useWorkspaceDetailQuery: () => ({ data: mocks.workspaceData }),
}));

vi.mock('@/client/lib/trpc', () => ({
  trpc: {
    workspace: {
      getInitStatus: { useQuery: () => ({ data: { status: 'READY' } }) },
    },
    automation: {
      workspaceOrigin: { useQuery: () => mocks.origin },
    },
  },
}));

vi.mock('@/components/ui/resizable', () => ({
  ResizableHandle: () => createElement('div'),
  ResizablePanel: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  ResizablePanelGroup: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
}));

vi.mock('@/hooks/use-mobile', () => ({ MOBILE_BREAKPOINT: 768, useIsMobile: () => mocks.mobile }));

vi.mock('./use-log-stream', () => ({
  useLogStream: () => ({
    connected: false,
    hasDisconnected: false,
    output: '',
  }),
}));

// The workspace tools have their own tests (right-panel-tools.test.tsx); this
// stand-in records what the panel asks them to show.
vi.mock('./right-panel-tools', () => ({
  TopPanelArea: (props: { activeTopTab: string }) => {
    mocks.topPanelProps(props);
    return createElement('div', { 'data-testid': 'top-panel', 'data-tab': props.activeTopTab });
  },
}));

vi.mock('@/client/features/inbox', () => ({
  useWorkspaceUnreadCounts: () => ({ data: { 'workspace-1': 2 } }),
  UnreadMailBadge: () => null,
}));

vi.mock('@/client/components/terminal-instance', () => ({
  // Stands in for xterm: replays the snapshot, then writes chunks to the DOM.
  TerminalInstance: function MockTerminalInstance({ output }: { output: TerminalOutputStream }) {
    const ref = useRef<HTMLPreElement>(null);
    useEffect(() => {
      const pre = ref.current;
      if (!pre) {
        return;
      }
      pre.textContent = output.snapshot();
      return output.subscribe((event) => {
        pre.textContent =
          event.type === 'append' ? `${pre.textContent}${event.data}` : event.output;
      });
    }, [output]);
    return createElement('pre', { 'data-testid': 'terminal-output', ref });
  },
}));
vi.mock('./use-terminal-websocket', () => ({
  useTerminalWebSocket: (options: typeof mocks.terminalOptions) => {
    mocks.terminalOptions = options;
    return {
      connected: true,
      create: mocks.createTerminal,
      sendInput: vi.fn(),
      resize: vi.fn(),
      destroy: mocks.destroyTerminal,
      setActive: mocks.selectTerminal,
    };
  },
}));

/** The top tab the panel shows, from the props it last gave the workspace tools. */
const topPanelTab = (container: HTMLElement) =>
  container.querySelector('[data-testid="top-panel"]')?.getAttribute('data-tab');

function Navigation() {
  const { rightPanelVisible, setRightPanelVisible, setActiveTopTab } = useWorkspacePanel();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setActiveTopTab('agents');
          setRightPanelVisible(true);
        }}
      >
        Open agents
      </button>
      <button type="button" onClick={() => setRightPanelVisible(false)}>
        Close panel
      </button>
      {rightPanelVisible && <RightPanel workspaceId="workspace-1" />}
    </>
  );
}

describe('RightPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      writable: true,
      value: true,
    });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    localStorage.clear();
    mocks.mobile = false;
    mocks.terminalOptions = null;
    mocks.workspaceData = {
      periodicTaskId: null,
      creationSource: 'MANUAL',
    };
    mocks.origin = { data: undefined, error: null };
    mocks.topPanelProps.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    void act(() => root.unmount());
    document.body.innerHTML = '';
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  function render(workspaceId = 'workspace-1', onTakeScreenshots?: () => Promise<void>) {
    void act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId={workspaceId}>
            <RightPanel
              workspaceId={workspaceId}
              selectedSessionId="session-1"
              selectedSessionName="Session 1"
              selectedSessionReady
              selectedSessionControlId="control-1"
              selectedSessionControlRuntimeId="runtime-1"
              onTakeScreenshots={onTakeScreenshots}
              onOpenSubagent={onOpenSubagent}
            />
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
  }

  const onOpenSubagent = vi.fn();

  it('gives the workspace tools the selected session and the workspace facts', () => {
    mocks.workspaceData = { periodicTaskId: 'task-1', creationSource: 'MANUAL', projectId: 'p-1' };
    render();
    expect(mocks.topPanelProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        compact: false,
        workspaceId: 'workspace-1',
        projectId: 'p-1',
        unreadCount: 2,
        activeTopTab: 'periodic-task',
        periodicTaskId: 'task-1',
        hasEventOrigin: false,
        isParentWorkspace: true,
        isTakingScreenshots: false,
        onTakeScreenshots: undefined,
        selectedSessionId: 'session-1',
        selectedSessionName: 'Session 1',
        selectedSessionReady: true,
        selectedSessionControlId: 'control-1',
        selectedSessionControlRuntimeId: 'runtime-1',
        onOpenSubagent,
      })
    );
  });

  it('opens Screenshots when the tools take screenshots', () => {
    const onTakeScreenshots = vi.fn(() => Promise.resolve());
    render('workspace-1', onTakeScreenshots);
    const props = mocks.topPanelProps.mock.lastCall?.[0] as { onTakeScreenshots?: () => void };
    act(() => props.onTakeScreenshots?.());
    expect(onTakeScreenshots).toHaveBeenCalledTimes(1);
    expect(topPanelTab(container)).toBe('screenshots');
    expect(localStorage.getItem('workspace-right-panel-tab-workspace-1')).toBe('screenshots');
  });

  it('stores a tool the user picks', () => {
    render();
    const props = mocks.topPanelProps.mock.lastCall?.[0] as {
      onTopTabChange: (tab: string) => void;
    };
    act(() => props.onTopTabChange('inbox'));
    expect(topPanelTab(container)).toBe('inbox');
    expect(localStorage.getItem('workspace-right-panel-tab-workspace-1')).toBe('inbox');
  });

  it('keeps restored terminal tabs while viewing Logs and reopens the selected terminal', async () => {
    render();
    await act(() =>
      mocks.terminalOptions?.onTerminalList?.([
        { id: 'first', createdAt: '', outputBuffer: 'first output' },
        { id: 'second', createdAt: '', outputBuffer: 'second output' },
      ])
    );
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
    expect(button('Terminal 2')).toBeDefined();
    await act(async () => button('Terminal 2').click());
    await vi.dynamicImportSettled();
    expect(container.querySelector('[data-testid="terminal-output"]')?.textContent).toBe(
      'second output'
    );
    act(() => button('Logs').click());
    expect(button('Terminal 2')).toBeDefined();
    expect(container.querySelector('[data-testid="terminal-output"]')).toBeNull();
    await act(async () => button('Terminal 2').click());
    expect(container.querySelector('[data-testid="terminal-output"]')?.textContent).toBe(
      'second output'
    );
    expect(mocks.selectTerminal).toHaveBeenLastCalledWith('second');
    expect(mocks.createTerminal).not.toHaveBeenCalled();
  });

  it('remembers the selected log source when switching back from the terminal', async () => {
    render();
    await act(() => mocks.terminalOptions?.onTerminalList?.([{ id: 'first', createdAt: '' }]));
    const tab = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (button) => button.textContent === label
      )!;

    act(() => tab('Logs').click());
    act(() => tab('Post-Run').click());
    expect(container.textContent).toContain('Waiting for post-run script output…');
    await act(async () => tab('Terminal 1').click());
    expect(container.querySelector('[aria-label="Log source"]')).toBeNull();
    act(() => tab('Logs').click());
    expect(tab('Post-Run').getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Waiting for post-run script output…');
  });

  it('writes terminal chunks without re-rendering the right panel, even while hidden', async () => {
    const commits = vi.fn();
    void act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="workspace-1">
            <Profiler id="right-panel" onRender={commits}>
              <RightPanel workspaceId="workspace-1" />
            </Profiler>
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    await act(() =>
      mocks.terminalOptions?.onTerminalList?.([
        { id: 'dev-server', createdAt: '', outputBuffer: 'ready\r\n' },
      ])
    );
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
    await act(async () => button('Terminal 1').click());
    await vi.dynamicImportSettled();
    const terminalOutput = () =>
      container.querySelector('[data-testid="terminal-output"]')?.textContent;
    expect(terminalOutput()).toBe('ready\r\n');
    commits.mockClear();

    act(() => {
      mocks.terminalOptions?.onOutput?.('dev-server', 'GET / 200\r\n');
      mocks.terminalOptions?.onOutput?.('dev-server', 'GET /app.js 200\r\n');
    });
    expect(terminalOutput()).toBe('ready\r\nGET / 200\r\nGET /app.js 200\r\n');
    expect(commits).not.toHaveBeenCalled();

    // A dev server keeps writing while the user reads logs.
    act(() => button('Logs').click());
    commits.mockClear();
    act(() => mocks.terminalOptions?.onOutput?.('dev-server', 'GET /hidden 200\r\n'));
    expect(commits).not.toHaveBeenCalled();

    await act(async () => button('Terminal 1').click());
    expect(terminalOutput()).toBe('ready\r\nGET / 200\r\nGET /app.js 200\r\nGET /hidden 200\r\n');
  });

  it('switches terminal tabs in one commit, with the tab bar and terminal in step', async () => {
    const commits = vi.fn();
    void act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="workspace-1">
            <Profiler id="right-panel" onRender={commits}>
              <RightPanel workspaceId="workspace-1" />
            </Profiler>
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    await act(() =>
      mocks.terminalOptions?.onTerminalList?.([
        { id: 'first', createdAt: '', outputBuffer: 'first output' },
        { id: 'second', createdAt: '', outputBuffer: 'second output' },
      ])
    );
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
    await act(async () => button('Terminal 1').click());
    await vi.dynamicImportSettled();
    commits.mockClear();

    await act(async () => button('Terminal 2').click());
    expect(commits).toHaveBeenCalledTimes(1);
    expect(button('Terminal 2').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-testid="terminal-output"]')?.textContent).toBe(
      'second output'
    );
  });

  it('creates Terminal 1 when the empty Terminal tab is clicked', async () => {
    render();
    act(() =>
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'Logs')?.click()
    );
    act(() => mocks.terminalOptions?.onTerminalList?.([]));
    expect(mocks.createTerminal).not.toHaveBeenCalled();
    const terminal = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Terminal'
    )!;
    await act(async () => terminal.click());
    expect(mocks.createTerminal).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Terminal 1');
    expect(container.textContent).not.toContain('No terminal open');
    await act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Close Terminal 1"]')?.click()
    );
    expect(mocks.createTerminal).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Terminal 1');
    await act(async () =>
      mocks.terminalOptions?.onCreated?.(
        'new-terminal',
        mocks.createTerminal.mock.calls[1]?.[0],
        'ready $'
      )
    );
    await vi.dynamicImportSettled();
    expect(container.querySelector('[data-testid="terminal-output"]')?.textContent).toBe('ready $');
  });

  it('shows only the selected tool on mobile and remembers it across closing the panel', () => {
    mocks.mobile = true;
    render();
    const changes = container.querySelector('[data-testid="top-panel"]');
    expect(topPanelTab(container)).toBe('changes');
    expect(changes?.closest('[hidden]')).toBeNull();
    const terminalTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Terminal'
    );
    void act(() =>
      terminalTab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    );
    expect(changes?.closest('[hidden]')).not.toBeNull();
    expect(terminalTab?.getAttribute('aria-selected')).toBe('true');
    // The provider outlives the drawer content.
    void act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="workspace-1">
            <span>Closed</span>
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    render();
    expect(
      container.querySelector('[data-testid="top-panel"]')?.closest('[hidden]')
    ).not.toBeNull();
    expect(
      [...container.querySelectorAll('button')]
        .find((b) => b.textContent === 'Terminal')
        ?.getAttribute('aria-selected')
    ).toBe('true');
  });

  it('selects Agents from outside the panel and preserves it when the panel remounts', () => {
    void act(() =>
      root.render(
        <TooltipProvider>
          <WorkspacePanelProvider workspaceId="workspace-1">
            <Navigation />
          </WorkspacePanelProvider>
        </TooltipProvider>
      )
    );
    expect(topPanelTab(container)).toBe('changes');
    void act(() => container.querySelector('button')?.click());
    expect(topPanelTab(container)).toBe('agents');
    expect(localStorage.getItem('workspace-right-panel-tab-workspace-1')).toBe('agents');
    void act(() => container.querySelectorAll('button')[1]?.click());
    expect(topPanelTab(container)).toBeUndefined();
    void act(() => container.querySelector('button')?.click());
    expect(topPanelTab(container)).toBe('agents');
  });

  it('selects Runs on mobile for an event-run workspace', () => {
    mocks.mobile = true;
    // The switcher scrolls a selected overflow tool into view; jsdom has no layout.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });
    mocks.workspaceData = {
      periodicTaskId: null,
      creationSource: 'EVENT_AGENT',
      projectId: 'project-1',
    };
    render();
    const selected = container.querySelector('[role="tab"][aria-selected="true"]');
    expect(selected?.textContent).toBe('Runs');
    expect(topPanelTab(container)).toBe('periodic-task');
    expect(mocks.topPanelProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ compact: true, hasEventOrigin: true, projectId: 'project-1' })
    );
    expect(container.querySelector('[data-testid="top-panel"]')?.closest('[hidden]')).toBeNull();
  });
});
