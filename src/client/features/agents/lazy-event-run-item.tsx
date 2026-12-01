import { lazy, Suspense } from 'react';
import { Loading } from '@/client/components/loading';
import type { EventRunItemProps } from './event-run-history';

// The board imports scheduling controls from this feature. The workspace's
// Runs tab loads the event history renderer only when it has a run to show.
const RunItem = lazy(() =>
  import('./event-run-history').then((module) => ({ default: module.EventRunItem }))
);

export function EventRunItem(props: EventRunItemProps) {
  return (
    <Suspense fallback={<Loading size="compact" message="Loading run…" />}>
      <RunItem {...props} />
    </Suspense>
  );
}
