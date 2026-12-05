import { createStore } from '@/client/lib/create-store';
import type { SubagentSelection } from './types';

/** An open selection as its session's subagent list last proved it, and its icon. */
export interface LiveSubagent {
  selection: SubagentSelection;
  iconIndex: number;
}

/**
 * The live state of every open subagent selection, keyed by parent session
 * and child ID (child IDs repeat across sessions). Each selection has one
 * writer, its tracker in `LiveSubagentsProvider`; readers subscribe to their
 * own entry, so an update re-renders only the views of that child.
 */
export interface LiveSubagentStore {
  get: (selection: SubagentSelection) => LiveSubagent | undefined;
  set: (live: LiveSubagent) => void;
  /** Drops the entry for a key from `getSubagentSelectionKey`. */
  delete: (key: string) => void;
  subscribe: (listener: () => void) => () => void;
}

export function getSubagentSelectionKey(selection: SubagentSelection): string {
  return JSON.stringify([selection.parentSessionId, selection.subagent.id]);
}

function isSameLiveSubagent(previous: LiveSubagent, next: LiveSubagent): boolean {
  return (
    previous.iconIndex === next.iconIndex &&
    previous.selection.parentSessionId === next.selection.parentSessionId &&
    previous.selection.parentSessionName === next.selection.parentSessionName &&
    previous.selection.subagent === next.selection.subagent
  );
}

export function createLiveSubagentStore(): LiveSubagentStore {
  const store = createStore<ReadonlyMap<string, LiveSubagent>>(new Map());
  return {
    get: (selection) => store.get().get(getSubagentSelectionKey(selection)),
    set: (live) => {
      const key = getSubagentSelectionKey(live.selection);
      const previous = store.get().get(key);
      if (previous && isSameLiveSubagent(previous, live)) {
        return;
      }
      store.set(new Map(store.get()).set(key, live));
    },
    delete: (key) => {
      if (!store.get().has(key)) {
        return;
      }
      const next = new Map(store.get());
      next.delete(key);
      store.set(next);
    },
    subscribe: store.subscribe,
  };
}
