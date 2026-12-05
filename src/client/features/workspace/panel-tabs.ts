import type { SubagentSelection } from '@/client/features/subagents';

/**
 * Pure transitions of the workspace main view's tab list. The panel context
 * applies them to its persisted state; nothing here touches storage or React.
 */

export interface MainViewTab {
  id: string;
  type: 'chat' | 'file' | 'diff' | 'screenshot' | 'closed-session' | 'subagent';
  path?: string; // for file/diff/screenshot tabs
  closedSessionId?: string; // for closed-session tabs
  subagentSelection?: SubagentSelection;
  label: string;
}

/** Tab types `openTab` creates; sub-agent tabs have their own commands. */
export type OpenableTabType = Exclude<MainViewTab['type'], 'subagent'>;

export const CHAT_TAB: MainViewTab = {
  id: 'chat',
  type: 'chat',
  label: 'Chat',
};

function isPathTab(type: OpenableTabType) {
  return type === 'file' || type === 'diff' || type === 'screenshot';
}

/**
 * The open tab showing the same file, diff, screenshot or closed session, so
 * opening it again selects that tab instead of adding a second one. Chat and
 * tabs opened without a path are never shared.
 */
export function findOpenTab(
  tabs: readonly MainViewTab[],
  type: OpenableTabType,
  path?: string
): MainViewTab | undefined {
  if (!path) {
    return undefined;
  }
  if (type === 'closed-session') {
    return tabs.find((tab) => tab.type === 'closed-session' && tab.closedSessionId === path);
  }
  if (isPathTab(type)) {
    return tabs.find((tab) => tab.type === type && tab.path === path);
  }
  return undefined;
}

/**
 * A new tab. Without a path its ID comes from `fallbackKey` (the caller passes
 * the time), and its label defaults to the path's last segment or the type.
 */
export function createTab(
  type: OpenableTabType,
  path: string | undefined,
  label: string | undefined,
  fallbackKey: number
): MainViewTab {
  return {
    id: `${type}-${path ?? fallbackKey}`,
    type,
    path: isPathTab(type) ? path : undefined,
    closedSessionId: type === 'closed-session' ? path : undefined,
    label: label ?? (path ? (path.split('/').pop() ?? path) : type),
  };
}

/** Every tab but `id`; the chat tab is never closed. */
export function removeTab(tabs: MainViewTab[], id: string): MainViewTab[] {
  return id === CHAT_TAB.id ? tabs : tabs.filter((tab) => tab.id !== id);
}

/**
 * The tab to show after closing `closedId`: the active tab when another one
 * closed, otherwise its left neighbour, or the first tab left, or chat.
 */
export function activeTabAfterClose(
  tabs: readonly MainViewTab[],
  activeTabId: string,
  closedId: string
): string {
  if (closedId === CHAT_TAB.id || closedId !== activeTabId) {
    return activeTabId;
  }
  const closedIndex = tabs.findIndex((tab) => tab.id === closedId);
  const remaining = tabs.filter((tab) => tab.id !== closedId);
  return (remaining[closedIndex - 1] ?? remaining[0] ?? CHAT_TAB).id;
}

export function getSubagentTabLabel(selection: SubagentSelection): string {
  return selection.subagent.name?.trim() || `Subagent ${selection.subagent.id.slice(0, 8)}`;
}

/** Parent session and child together, since child IDs repeat across sessions. */
export function getSubagentTabId(selection: SubagentSelection): string {
  return `subagent-${selection.parentSessionId}-${selection.subagent.id}`;
}

/** Refreshes the sub-agent's tab with this selection; other tabs are untouched. */
export function refreshSubagentTab(
  tabs: MainViewTab[],
  selection: SubagentSelection
): MainViewTab[] {
  const id = getSubagentTabId(selection);
  return tabs.map((tab) =>
    tab.id === id && tab.type === 'subagent'
      ? { ...tab, label: getSubagentTabLabel(selection), subagentSelection: selection }
      : tab
  );
}

/**
 * Replaces each sub-agent tab's selection with its live one when the live
 * summary differs, so a reload starts from the latest summary. Returns `tabs`
 * itself when nothing changed.
 */
export function refreshSubagentTabs(
  tabs: MainViewTab[],
  getLive: (selection: SubagentSelection) => SubagentSelection | undefined
): MainViewTab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    const stored = tab.type === 'subagent' ? tab.subagentSelection : undefined;
    const live = stored ? getLive(stored) : undefined;
    if (!(stored && live) || live.subagent === stored.subagent) {
      return tab;
    }
    changed = true;
    return { ...tab, label: getSubagentTabLabel(live), subagentSelection: live };
  });
  return changed ? next : tabs;
}

/** Refreshes the sub-agent's tab, or appends one when it is not open. */
export function upsertSubagentTab(
  tabs: MainViewTab[],
  selection: SubagentSelection
): MainViewTab[] {
  const id = getSubagentTabId(selection);
  if (tabs.some((tab) => tab.id === id && tab.type === 'subagent')) {
    return refreshSubagentTab(tabs, selection);
  }
  return [
    ...tabs,
    {
      id,
      type: 'subagent',
      label: getSubagentTabLabel(selection),
      subagentSelection: selection,
    },
  ];
}

/** Restores generated labels of unnamed legacy tabs and puts a missing chat tab first. */
export function normalizeStoredTabs(stored: MainViewTab[]): MainViewTab[] {
  const tabs = stored.map((tab) => {
    const selection = tab.subagentSelection;
    if (
      tab.type === 'subagent' &&
      selection &&
      !selection.subagent.name?.trim() &&
      tab.label === `Sub-agent ${selection.subagent.id.slice(0, 8)}`
    ) {
      return { ...tab, label: getSubagentTabLabel(selection) };
    }
    return tab;
  });
  return tabs.some((tab) => tab.id === CHAT_TAB.id) ? tabs : [CHAT_TAB, ...tabs];
}
