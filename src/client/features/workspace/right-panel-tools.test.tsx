// @vitest-environment jsdom

import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TopPanelArea } from './right-panel-tools';

const mocks = vi.hoisted(() => ({ agentsProps: vi.fn(), originProps: vi.fn() }));

// The tools are containers with their own queries; each stands in as a marker.
vi.mock('./agents-panel', () => ({
  AgentsPanel: (props: {
    sessionId: string | null;
    sessionReady: boolean;
    isParentWorkspace: boolean;
  }) => {
    mocks.agentsProps(props);
    return (
      <div
        data-testid="agents-panel"
        data-session={props.sessionId}
        data-ready={props.sessionReady}
        data-parent={props.isParentWorkspace}
      />
    );
  },
}));
vi.mock('@/client/features/inbox', () => ({
  UnreadMailBadge: ({ count }: { count?: number }) =>
    count ? <span data-testid="unread">{count}</span> : null,
  WorkspaceInboxPanel: () => <section data-testid="inbox-panel" />,
}));
vi.mock('./combined-changes-panel', () => ({
  CombinedChangesPanel: () => <div data-testid="changes-panel" />,
}));
vi.mock('./file-browser-panel', () => ({
  FileBrowserPanel: () => <div data-testid="files-panel" />,
}));
vi.mock('./periodic-task-panel', () => ({
  PeriodicTaskPanel: () => <div data-testid="periodic-task-panel" />,
}));
vi.mock('./screenshots-panel', () => ({
  ScreenshotsPanel: () => <div data-testid="screenshots-panel" />,
}));
vi.mock('./automation-origin-panel', () => ({
  AutomationOriginPanel: (props: { workspaceId: string; projectId: string }) => {
    mocks.originProps(props);
    return <div data-testid="automation-origin-panel" />;
  },
}));

type TopPanelAreaProps = ComponentProps<typeof TopPanelArea>;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  mocks.agentsProps.mockClear();
  mocks.originProps.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(overrides: Partial<TopPanelAreaProps> = {}) {
  const props: TopPanelAreaProps = {
    workspaceId: 'workspace-1',
    projectId: 'project-1',
    activeTopTab: 'changes',
    onTopTabChange: vi.fn(),
    isTakingScreenshots: false,
    periodicTaskId: null,
    hasEventOrigin: false,
    isParentWorkspace: true,
    selectedSessionId: 'session-1',
    selectedSessionName: 'Session 1',
    selectedSessionReady: true,
    onOpenSubagent: vi.fn(),
    ...overrides,
  };
  act(() =>
    root.render(
      <TooltipProvider>
        <TopPanelArea {...props} />
      </TooltipProvider>
    )
  );
  return props;
}

const tabLabels = () =>
  [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
const shown = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) !== null;

describe('TopPanelArea', () => {
  it('offers Runs only to a workspace with a periodic task or an event origin', () => {
    render();
    expect(tabLabels()).toEqual(['Changes', 'Files', 'Subagents', 'Inbox', 'Screenshots']);
    render({ periodicTaskId: 'task-1' });
    expect(tabLabels()).toContain('Runs');
    render({ hasEventOrigin: true });
    expect(tabLabels()).toContain('Runs');
  });

  it('shows only the selected tool', () => {
    render();
    expect(shown('changes-panel')).toBe(true);
    expect(shown('files-panel')).toBe(false);
    render({ activeTopTab: 'files' });
    expect(shown('files-panel')).toBe(true);
    expect(shown('changes-panel')).toBe(false);
    render({ activeTopTab: 'screenshots' });
    expect(shown('screenshots-panel')).toBe(true);
  });

  it('opens Inbox from the toolbar and shows its unread count', () => {
    const { onTopTabChange } = render({ unreadCount: 3 });
    const inbox = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes('Inbox')
    );
    expect(inbox?.querySelector('[data-testid="unread"]')?.textContent).toBe('3');
    act(() => inbox?.click());
    expect(onTopTabChange).toHaveBeenLastCalledWith('inbox');

    render({ activeTopTab: 'inbox' });
    expect(shown('inbox-panel')).toBe(true);
  });

  it('shows a scheduled workspace its periodic task under Runs', () => {
    render({ activeTopTab: 'periodic-task', periodicTaskId: 'task-1' });
    expect(shown('periodic-task-panel')).toBe(true);
    expect(shown('automation-origin-panel')).toBe(false);
  });

  it('shows an event-run workspace the automation that started it under Runs', () => {
    render({ activeTopTab: 'periodic-task', hasEventOrigin: true });
    expect(shown('automation-origin-panel')).toBe(true);
    expect(shown('periodic-task-panel')).toBe(false);
    expect(mocks.originProps).toHaveBeenLastCalledWith({
      workspaceId: 'workspace-1',
      projectId: 'project-1',
    });
  });

  it('shows no Runs content once the workspace has no automation', () => {
    render({ activeTopTab: 'periodic-task' });
    expect(shown('periodic-task-panel')).toBe(false);
    expect(shown('automation-origin-panel')).toBe(false);
  });

  it.each([
    ['parent', true],
    ['child', false],
  ])('always labels the tab Subagents for a %s workspace', (_kind, isParentWorkspace) => {
    const { onTopTabChange } = render({ isParentWorkspace });
    const agentsTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (tab) => tab.textContent === 'Subagents'
    );
    expect(agentsTab).toBeDefined();
    expect(container.textContent).not.toContain('Children');
    act(() => agentsTab?.click());
    expect(onTopTabChange).toHaveBeenLastCalledWith('agents');

    render({ activeTopTab: 'agents', isParentWorkspace });
    const agentsPanel = container.querySelector('[data-testid="agents-panel"]');
    expect(agentsPanel?.getAttribute('data-session')).toBe('session-1');
    expect(agentsPanel?.getAttribute('data-ready')).toBe('true');
    expect(agentsPanel?.getAttribute('data-parent')).toBe(String(isParentWorkspace));
    expect(mocks.agentsProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionName: 'Session 1' })
    );
  });

  it('hides its toolbar in the compact layout, where the tool switcher replaces it', () => {
    render({ compact: true });
    expect(container.querySelector('[aria-label="Workspace tools"]')?.hasAttribute('hidden')).toBe(
      true
    );
    expect(shown('changes-panel')).toBe(true);
  });
});
