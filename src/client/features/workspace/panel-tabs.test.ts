import { describe, expect, it } from 'vitest';
import type { SubagentSelection } from '@/client/features/subagents';
import {
  activeTabAfterClose,
  CHAT_TAB,
  createTab,
  findOpenTab,
  getSubagentTabId,
  type MainViewTab,
  normalizeStoredTabs,
  refreshSubagentTab,
  refreshSubagentTabs,
  removeTab,
  upsertSubagentTab,
} from './panel-tabs';

const fileTab: MainViewTab = { id: 'file-src/a.ts', type: 'file', path: 'src/a.ts', label: 'a.ts' };
const diffTab: MainViewTab = { id: 'diff-src/a.ts', type: 'diff', path: 'src/a.ts', label: 'a.ts' };
const closedTab: MainViewTab = {
  id: 'closed-session-s1',
  type: 'closed-session',
  closedSessionId: 's1',
  label: 'Old chat',
};
const tabs = [CHAT_TAB, fileTab, diffTab, closedTab];
const ids = (value: readonly MainViewTab[]) => value.map((tab) => tab.id);

function selection(
  name: string | null,
  overrides: Partial<SubagentSelection['subagent']> = {}
): SubagentSelection {
  return {
    parentSessionId: 'session-1',
    parentSessionName: 'Chat 1',
    subagent: {
      id: 'child-1234567890',
      name,
      status: 'running',
      createdAt: '2026-08-10T10:00:00.000Z',
      updatedAt: '2026-08-10T10:01:00.000Z',
      completedAt: null,
      latestActivity: null,
      resultPreview: null,
      ...overrides,
    },
  };
}

describe('findOpenTab', () => {
  it('finds the tab of the same type and path, not another type on that path', () => {
    expect(findOpenTab(tabs, 'file', 'src/a.ts')).toBe(fileTab);
    expect(findOpenTab(tabs, 'diff', 'src/a.ts')).toBe(diffTab);
    expect(findOpenTab(tabs, 'screenshot', 'src/a.ts')).toBeUndefined();
  });

  it('finds a closed session by its session ID', () => {
    expect(findOpenTab(tabs, 'closed-session', 's1')).toBe(closedTab);
    expect(findOpenTab(tabs, 'closed-session', 's2')).toBeUndefined();
  });

  it('never shares a tab opened without a path, or chat', () => {
    expect(findOpenTab(tabs, 'file')).toBeUndefined();
    expect(findOpenTab(tabs, 'chat', 'chat')).toBeUndefined();
  });
});

describe('createTab', () => {
  it('names a path tab after its last segment unless given a label', () => {
    expect(createTab('file', 'src/lib/b.ts', undefined, 1)).toEqual({
      id: 'file-src/lib/b.ts',
      type: 'file',
      path: 'src/lib/b.ts',
      closedSessionId: undefined,
      label: 'b.ts',
    });
    expect(createTab('screenshot', '/tmp/capture.png', 'Capture', 1)).toMatchObject({
      path: '/tmp/capture.png',
      label: 'Capture',
    });
  });

  it('keeps a closed session ID out of the path', () => {
    expect(createTab('closed-session', 's2', 'Old chat', 1)).toEqual({
      id: 'closed-session-s2',
      type: 'closed-session',
      path: undefined,
      closedSessionId: 's2',
      label: 'Old chat',
    });
  });

  it('takes its ID from the fallback key and its label from the type without a path', () => {
    expect(createTab('diff', undefined, undefined, 42)).toMatchObject({
      id: 'diff-42',
      label: 'diff',
    });
  });
});

describe('closing a tab', () => {
  it('shows the left neighbour after closing the active tab', () => {
    expect(activeTabAfterClose(tabs, diffTab.id, diffTab.id)).toBe(fileTab.id);
    expect(ids(removeTab(tabs, diffTab.id))).toEqual([CHAT_TAB.id, fileTab.id, closedTab.id]);
  });

  it('shows the first tab left when the closed tab had no left neighbour', () => {
    const withoutChatFirst = [fileTab, CHAT_TAB];
    expect(activeTabAfterClose(withoutChatFirst, fileTab.id, fileTab.id)).toBe(CHAT_TAB.id);
  });

  it('keeps the active tab when another one closes', () => {
    expect(activeTabAfterClose(tabs, fileTab.id, closedTab.id)).toBe(fileTab.id);
  });

  it('falls back to chat when no tab is left', () => {
    expect(activeTabAfterClose([fileTab], fileTab.id, fileTab.id)).toBe(CHAT_TAB.id);
  });

  it('never closes chat', () => {
    expect(removeTab(tabs, CHAT_TAB.id)).toBe(tabs);
    expect(activeTabAfterClose(tabs, CHAT_TAB.id, CHAT_TAB.id)).toBe(CHAT_TAB.id);
  });
});

describe('sub-agent tabs', () => {
  it('appends a tab for a new sub-agent, named after it', () => {
    const next = upsertSubagentTab(tabs, selection('Security review'));
    expect(next.at(-1)).toEqual({
      id: 'subagent-session-1-child-1234567890',
      type: 'subagent',
      label: 'Security review',
      subagentSelection: selection('Security review'),
    });
    expect(next).toHaveLength(tabs.length + 1);
  });

  it('refreshes an open sub-agent tab in place instead of adding another', () => {
    const opened = upsertSubagentTab(tabs, selection('Security review'));
    const updated = selection('Security review', { status: 'completed' });
    const next = upsertSubagentTab(opened, updated);
    expect(ids(next)).toEqual(ids(opened));
    expect(next.at(-1)?.subagentSelection).toBe(updated);
  });

  it('names an unnamed sub-agent from its ID', () => {
    expect(upsertSubagentTab([], selection('  ')).at(-1)?.label).toBe('Subagent child-12');
  });

  it('keeps equal child IDs under different parent sessions apart', () => {
    const other = { ...selection('Other'), parentSessionId: 'session-2' };
    expect(getSubagentTabId(other)).not.toBe(getSubagentTabId(selection('Other')));
    const next = upsertSubagentTab(upsertSubagentTab([], selection('One')), other);
    expect(next).toHaveLength(2);
  });

  it('refreshes only an open tab and never opens one', () => {
    expect(refreshSubagentTab(tabs, selection('Security review'))).toEqual(tabs);
    const opened = upsertSubagentTab(tabs, selection('Old name'));
    const refreshed = refreshSubagentTab(opened, selection('New name'));
    expect(ids(refreshed)).toEqual(ids(opened));
    expect(refreshed.at(-1)?.label).toBe('New name');
  });

  it('stores each live summary that differs and returns the same tabs otherwise', () => {
    const stored = selection('Old name');
    const opened = upsertSubagentTab(tabs, stored);
    expect(refreshSubagentTabs(opened, () => undefined)).toBe(opened);
    expect(refreshSubagentTabs(opened, () => ({ ...stored }))).toBe(opened);

    const live = selection('New name', { status: 'completed' });
    const refreshed = refreshSubagentTabs(opened, (current) =>
      current.subagent === stored.subagent ? live : undefined
    );
    expect(ids(refreshed)).toEqual(ids(opened));
    expect(refreshed.slice(0, -1)).toEqual(tabs);
    expect(refreshed.at(-1)).toEqual(
      expect.objectContaining({ label: 'New name', subagentSelection: live })
    );
  });
});

describe('normalizeStoredTabs', () => {
  it('puts chat first when the stored tabs lack it, and leaves stored order alone', () => {
    expect(ids(normalizeStoredTabs([fileTab]))).toEqual([CHAT_TAB.id, fileTab.id]);
    expect(normalizeStoredTabs(tabs)).toEqual(tabs);
  });

  it('restores the generated label of an unnamed legacy sub-agent tab', () => {
    const stored = upsertSubagentTab([CHAT_TAB], selection(null)).map((tab) =>
      tab.type === 'subagent' ? { ...tab, label: 'Sub-agent child-12' } : tab
    );
    expect(normalizeStoredTabs(stored).at(-1)?.label).toBe('Subagent child-12');
  });
});
