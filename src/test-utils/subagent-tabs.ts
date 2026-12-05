import { vi } from 'vitest';
import type { SubagentSelection } from '@/client/features/subagents';

export function subagentTabId(selection: SubagentSelection): string {
  return `subagent-${selection.parentSessionId}-${selection.subagent.id}`;
}

export function seedSubagentTab(
  workspaceId: string,
  selection: SubagentSelection,
  activeTabId = subagentTabId(selection)
) {
  localStorage.setItem(
    `workspace-panel-tabs-${workspaceId}`,
    JSON.stringify([
      { id: 'chat', type: 'chat', label: 'Chat' },
      {
        id: subagentTabId(selection),
        type: 'subagent',
        label: selection.subagent.name,
        subagentSelection: selection,
      },
    ])
  );
  localStorage.setItem(`workspace-panel-active-tab-${workspaceId}`, activeTabId);
}

export function createLoadingSubagentTranscriptQuery() {
  return {
    data: undefined,
    error: null,
    isLoading: true,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(() => Promise.resolve()),
    refetch: vi.fn(() => Promise.resolve()),
  };
}

/** `session.listSubagents` before its first page arrives; open sub-agent tabs keep their stored summary. */
export function createPendingSubagentListQuery() {
  return {
    data: undefined,
    dataUpdatedAt: 0,
    error: null,
    hasNextPage: false,
    isFetchedAfterMount: false,
    isFetching: true,
    isFetchingNextPage: false,
    isRefetching: false,
    isSuccess: false,
    fetchNextPage: vi.fn(() => Promise.resolve()),
    refetch: vi.fn(() => Promise.resolve({ isSuccess: false, dataUpdatedAt: 0 })),
  };
}

export function setupSubagentTabTestEnvironment() {
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

export function cleanupSubagentTabTestEnvironment() {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
}
