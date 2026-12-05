import { describe, expect, it, vi } from 'vitest';
import { createLiveSubagentStore, getSubagentSelectionKey } from './live-subagent-store';
import type { SubagentSelection } from './types';

function selection(
  parentSessionId = 'session-1',
  overrides: Partial<SubagentSelection['subagent']> = {}
): SubagentSelection {
  return {
    parentSessionId,
    parentSessionName: 'Chat 1',
    subagent: {
      id: 'child-1',
      name: 'Security review',
      status: 'running',
      createdAt: '2026-08-10T10:00:00.000Z',
      updatedAt: '2026-08-10T10:01:00.000Z',
      completedAt: null,
      latestActivity: 'Inspecting auth',
      resultPreview: null,
      ...overrides,
    },
  };
}

describe('createLiveSubagentStore', () => {
  it('keeps equal child IDs under different parent sessions apart', () => {
    const store = createLiveSubagentStore();
    const first = { selection: selection('session-1'), iconIndex: 0 };
    const second = { selection: selection('session-2'), iconIndex: 3 };
    store.set(first);
    store.set(second);

    expect(store.get(selection('session-1'))).toBe(first);
    expect(store.get(selection('session-2'))).toBe(second);
    expect(store.get(selection('session-3'))).toBeUndefined();
  });

  it('notifies only when an entry changes and keeps the published entry otherwise', () => {
    const store = createLiveSubagentStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const stored = selection();
    const live = { selection: stored, iconIndex: 1 };
    store.set(live);
    expect(listener).toHaveBeenCalledTimes(1);

    // A newly built entry with the same summary object changes nothing.
    store.set({ selection: { ...stored }, iconIndex: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get(stored)).toBe(live);

    store.set({ selection: { ...stored }, iconIndex: 2 });
    store.set({
      selection: { ...stored, subagent: { ...stored.subagent, status: 'completed' } },
      iconIndex: 2,
    });
    store.set({ selection: { ...stored, parentSessionName: 'Renamed chat' }, iconIndex: 2 });
    expect(listener).toHaveBeenCalledTimes(4);
    expect(store.get(stored)?.selection.parentSessionName).toBe('Renamed chat');
  });

  it('deletes an entry by key and ignores unknown keys', () => {
    const store = createLiveSubagentStore();
    const listener = vi.fn();
    const stored = selection();
    store.set({ selection: stored, iconIndex: 0 });
    store.subscribe(listener);

    store.delete(getSubagentSelectionKey(selection('session-2')));
    expect(listener).not.toHaveBeenCalled();

    store.delete(getSubagentSelectionKey(stored));
    expect(listener).toHaveBeenCalledOnce();
    expect(store.get(stored)).toBeUndefined();
  });
});
