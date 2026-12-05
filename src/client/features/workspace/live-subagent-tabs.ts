import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import type { SubagentSelection } from '@/client/features/subagents';
import { createStore } from '@/client/lib/create-store';
import { getSubagentTabId } from './panel-tabs';

/** An open sub-agent tab's selection as its session's list last proved it, and its icon. */
export interface LiveSubagentTab {
  selection: SubagentSelection;
  iconIndex: number;
}

/**
 * The live state of every open sub-agent tab, keyed by tab ID. Each tab has
 * one writer, its tracker in `LiveSubagentTrackers`; readers subscribe to their
 * own entry, so an update re-renders only the views of that child.
 */
export interface LiveSubagentTabStore {
  get: (selection: SubagentSelection) => LiveSubagentTab | undefined;
  set: (live: LiveSubagentTab) => void;
  /** Drops the entry for a tab ID. */
  delete: (tabId: string) => void;
  subscribe: (listener: () => void) => () => void;
}

function isSameLiveSubagentTab(previous: LiveSubagentTab, next: LiveSubagentTab): boolean {
  return (
    previous.iconIndex === next.iconIndex &&
    previous.selection.parentSessionId === next.selection.parentSessionId &&
    previous.selection.parentSessionName === next.selection.parentSessionName &&
    previous.selection.subagent === next.selection.subagent
  );
}

export function createLiveSubagentTabStore(): LiveSubagentTabStore {
  const store = createStore<ReadonlyMap<string, LiveSubagentTab>>(new Map());
  return {
    get: (selection) => store.get().get(getSubagentTabId(selection)),
    set: (live) => {
      const key = getSubagentTabId(live.selection);
      const previous = store.get().get(key);
      if (previous && isSameLiveSubagentTab(previous, live)) {
        return;
      }
      store.set(new Map(store.get()).set(key, live));
    },
    delete: (tabId) => {
      if (!store.get().has(tabId)) {
        return;
      }
      const next = new Map(store.get());
      next.delete(tabId);
      store.set(next);
    },
    subscribe: store.subscribe,
  };
}

export const LiveSubagentTabsContext = createContext<LiveSubagentTabStore | null>(null);

const noSubscription = () => () => undefined;

/**
 * The live state of an open sub-agent tab. Outside a `WorkspacePanelProvider`,
 * or before its tracker first publishes, it is the selection as given.
 */
export function useLiveSubagentTab(selection: SubagentSelection): LiveSubagentTab {
  const store = useContext(LiveSubagentTabsContext);
  const live = useSyncExternalStore(store?.subscribe ?? noSubscription, () =>
    store?.get(selection)
  );
  const unpublished = useMemo(() => ({ selection, iconIndex: 0 }), [selection]);
  return live ?? unpublished;
}
