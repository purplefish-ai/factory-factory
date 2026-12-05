import { memo, useLayoutEffect } from 'react';
import { type SubagentSelection, useLiveSubagent } from '@/client/features/subagents';
import type { LiveSubagentTabStore } from './live-subagent-tabs';
import { getSubagentTabId } from './panel-tabs';

/** Publishes one tab's live state; it is the entry's only writer. */
const LiveSubagentTracker = memo(function LiveSubagentTracker({
  store,
  selection,
}: {
  store: LiveSubagentTabStore;
  selection: SubagentSelection;
}) {
  const live = useLiveSubagent(selection);
  const tabId = getSubagentTabId(selection);
  // A layout effect publishes before paint for readers already subscribed; a
  // reader that mounts with its tracker shows the stored selection until then.
  useLayoutEffect(() => {
    store.set(live);
  }, [store, live]);
  useLayoutEffect(() => () => store.delete(tabId), [store, tabId]);
  return null;
});

/**
 * One tracker per open sub-agent tab follows its session's subagent list and
 * writes `store`. The panel loads this module lazily: the subagents feature
 * reaches the chat transcript, which must stay out of the startup bundle.
 */
export function LiveSubagentTrackers({
  store,
  selections,
}: {
  store: LiveSubagentTabStore;
  selections: readonly SubagentSelection[];
}) {
  return selections.map((selection) => (
    <LiveSubagentTracker key={getSubagentTabId(selection)} store={store} selection={selection} />
  ));
}
