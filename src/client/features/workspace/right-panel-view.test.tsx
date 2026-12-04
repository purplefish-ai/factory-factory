// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RightPanelView } from './right-panel-view';
import { rightPanelModelFixture, terminalTabsFixture } from './right-panel-view.story-fixtures';
import type { RightPanelModel } from './use-right-panel-model';

// react-resizable-panels measures with ResizeObserver, which jsdom lacks.
vi.mock('@/components/ui/resizable', () => ({
  ResizableHandle: () => null,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(overrides: Partial<RightPanelModel> = {}) {
  act(() =>
    root.render(
      <TooltipProvider>
        <RightPanelView
          workspaceId="workspace-1"
          model={rightPanelModelFixture(overrides)}
          topPanel={<div data-testid="top-panel">Changes</div>}
          setupLogsPanel={<div data-testid="setup-logs-panel">Setup log</div>}
        />
      </TooltipProvider>
    )
  );
}

const tab = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (button) => button.textContent === label
  );
const tone = (label: string) =>
  tab(label)?.querySelector('[data-status-tone]')?.getAttribute('data-status-tone');
const logSource = () => container.querySelector('[role="tablist"][aria-label="Log source"]');
const terminalPane = () => container.querySelector<HTMLElement>('[data-testid="terminal-pane"]');

describe('RightPanelView', () => {
  it('renders the workspace tools above the logs', () => {
    render();
    expect(container.querySelector('[data-testid="top-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="setup-logs-panel"]')).not.toBeNull();
  });

  it('shows the group dot on Logs and each source dot in the source bar', () => {
    render({
      logsGroupStatus: 'danger',
      logStatuses: { 'setup-logs': 'success', 'dev-logs': 'danger', 'post-run-logs': 'working' },
    });
    expect(tone('Logs')).toBe('danger');
    expect(tone('Setup')).toBe('success');
    expect(tone('Dev')).toBe('danger');
    expect(tone('Post-Run')).toBe('working');
  });

  it('selects the last shown source and runs the model commands from the tabs', () => {
    const onBottomTabChange = vi.fn();
    const onOpenLogs = vi.fn();
    render({
      activeBottomTab: 'post-run-logs',
      lastLogsTab: 'post-run-logs',
      onBottomTabChange,
      onOpenLogs,
    });
    expect(tab('Post-Run')?.getAttribute('aria-selected')).toBe('true');
    expect(tab('Setup')?.getAttribute('aria-selected')).toBe('false');
    expect(tab('Logs')?.getAttribute('aria-selected')).toBe('true');

    act(() => tab('Dev')?.click());
    expect(onBottomTabChange).toHaveBeenLastCalledWith('dev-logs');
    act(() => tab('Logs')?.click());
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
  });

  it('shows each streamed log, or its own placeholder before output arrives', () => {
    render({ activeBottomTab: 'dev-logs', lastLogsTab: 'dev-logs' });
    const placeholder = container.querySelector('pre');
    expect(placeholder?.textContent).toBe('Waiting for dev server output…');
    expect(placeholder?.className).toContain('italic');

    render({
      activeBottomTab: 'dev-logs',
      lastLogsTab: 'dev-logs',
      devLogsOutput: 'Connected!\n\nready on :3000\n',
    });
    const output = container.querySelector('pre');
    expect(output?.textContent).toBe('Connected!\n\nready on :3000\n');
    expect(output?.className).not.toContain('italic');
    expect(container.querySelector('[data-testid="setup-logs-panel"]')).toBeNull();

    render({ activeBottomTab: 'post-run-logs', lastLogsTab: 'post-run-logs' });
    expect(container.querySelector('pre')?.textContent).toBe('Waiting for post-run script output…');
    render({
      activeBottomTab: 'post-run-logs',
      lastLogsTab: 'post-run-logs',
      postRunLogsOutput: 'post-run done\n',
    });
    expect(container.querySelector('pre')?.textContent).toBe('post-run done\n');
  });

  it('opens the empty Terminal tab without asking for a second terminal', () => {
    const onBottomTabChange = vi.fn();
    const newTab = vi.fn();
    render({ onBottomTabChange, terminal: terminalTabsFixture({ newTab }) });
    expect(tab('Terminal')?.getAttribute('aria-selected')).toBe('false');

    act(() => tab('Terminal')?.click());
    expect(onBottomTabChange).toHaveBeenLastCalledWith('terminal');
    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')?.click()
    );
    expect(onBottomTabChange).toHaveBeenCalledTimes(2);
    expect(newTab).not.toHaveBeenCalled();
  });

  it('selects, opens and closes terminal tabs through the terminal commands', () => {
    const onBottomTabChange = vi.fn();
    const selectTab = vi.fn();
    const newTab = vi.fn();
    const closeTab = vi.fn();
    const terminal = terminalTabsFixture({
      tabs: [
        { id: 'first', label: 'Terminal 1', terminalId: 't-1' },
        { id: 'second', label: 'Terminal 2', terminalId: 't-2' },
      ],
      activeTabId: 'first',
      selectTab,
      newTab,
      closeTab,
    });
    render({ onBottomTabChange, terminal });
    // The active terminal is not selected while Logs is shown.
    expect(tab('Terminal 1')?.getAttribute('aria-selected')).toBe('false');

    act(() => tab('Terminal 2')?.click());
    expect(onBottomTabChange).toHaveBeenLastCalledWith('terminal');
    expect(selectTab).toHaveBeenLastCalledWith('second');
    act(() =>
      container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')?.click()
    );
    expect(newTab).toHaveBeenCalledTimes(1);
    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Close Terminal 2"]')?.click()
    );
    expect(closeTab).toHaveBeenLastCalledWith('second');

    render({ activeBottomTab: 'terminal', terminal });
    expect(tab('Terminal 1')?.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the terminal pane mounted but hidden while a log is shown', () => {
    render();
    expect(logSource()).not.toBeNull();
    expect(terminalPane()?.hidden).toBe(true);

    render({ activeBottomTab: 'terminal' });
    expect(logSource()).toBeNull();
    expect(terminalPane()?.hidden).toBe(false);
    expect(container.querySelector('[data-testid="setup-logs-panel"]')).toBeNull();
  });
});
