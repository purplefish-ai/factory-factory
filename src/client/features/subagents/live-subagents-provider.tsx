import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import {
  getSubagentSelectionKey,
  type LiveSubagent,
  type LiveSubagentStore,
} from './live-subagent-store';
import type { SubagentSelection } from './types';
import { useRefreshedSubagent } from './use-refreshed-subagent';

const LiveSubagentStoreContext = createContext<LiveSubagentStore | null>(null);

const noSubscription = () => () => undefined;

/** Publishes one selection's live state; it is the entry's only writer. */
const LiveSubagentTracker = memo(function LiveSubagentTracker({
  store,
  selection,
}: {
  store: LiveSubagentStore;
  selection: SubagentSelection;
}) {
  const live = useRefreshedSubagent(selection);
  const key = getSubagentSelectionKey(selection);
  // Layout effects publish before paint, so readers never show an older entry.
  useLayoutEffect(() => {
    store.set(live);
  }, [store, live]);
  useLayoutEffect(() => () => store.delete(key), [store, key]);
  return null;
});

/**
 * Owns the live state of the open subagent `selections`: one tracker per
 * selection follows its session's subagent list and writes `store`, and every
 * view of that child reads it with `useLiveSubagent`. The owner of the
 * selections creates `store` and may subscribe to persist what it learns.
 */
export function LiveSubagentsProvider({
  store,
  selections,
  children,
}: {
  store: LiveSubagentStore;
  selections: readonly SubagentSelection[];
  children: ReactNode;
}) {
  return (
    <LiveSubagentStoreContext value={store}>
      {children}
      {selections.map((selection) => (
        <LiveSubagentTracker
          key={getSubagentSelectionKey(selection)}
          store={store}
          selection={selection}
        />
      ))}
    </LiveSubagentStoreContext>
  );
}

/**
 * The live state of an open selection. Outside a `LiveSubagentsProvider`, or
 * before its tracker first publishes, it is the selection as given.
 */
export function useLiveSubagent(selection: SubagentSelection): LiveSubagent {
  const store = useContext(LiveSubagentStoreContext);
  const live = useSyncExternalStore(store?.subscribe ?? noSubscription, () =>
    store?.get(selection)
  );
  const unpublished = useMemo(() => ({ selection, iconIndex: 0 }), [selection]);
  return live ?? unpublished;
}
