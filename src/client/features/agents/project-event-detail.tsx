import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { Link } from 'react-router';
import { useEventDecisionPages } from '@/client/data/agent-query-cache';
import { Badge } from '@/components/ui/badge';
import type { EventSummary } from '@/shared/automation-event-history';
import { EventEvaluationItem } from './event-evaluation-history';
import { EventHistoryFrame, EventTime } from './event-history-frame';

/** List and detail share only the provider metadata the server has validated. */
export function EventSummaryRow({ event, to }: { event: EventSummary; to?: string }) {
  const slack = event.provider === 'SLACK';
  const label = (
    <>
      <Badge variant="secondary">{slack ? 'Slack' : 'GitHub'}</Badge>
      <span className="font-medium">
        {slack ? '' : 'Issue '}
        {event.action.replaceAll('_', ' ')}
      </span>
      <span className="min-w-0 break-all text-muted-foreground">
        {slack ? 'Channel' : 'Repository'} {event.scopeId}
      </span>
    </>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
      <div className="min-w-0 space-y-2">
        {to ? (
          <Link
            to={to}
            className="flex flex-wrap items-center gap-2 rounded-sm text-primary hover:underline focus-ring"
          >
            {label}
          </Link>
        ) : (
          <div className="flex flex-wrap items-center gap-2">{label}</div>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <EventTime value={event.occurredAt} prefix="Occurred" />
          <EventTime value={event.observedAt} prefix="Observed" />
        </div>
      </div>
      {event.sourceUrl && (
        <a
          href={event.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          {slack ? 'View Slack message' : 'View GitHub issue'}{' '}
          <ArrowSquareOutIcon className="size-3" aria-hidden="true" />
          <span className="sr-only"> (opens in new tab)</span>
        </a>
      )}
    </div>
  );
}

export function ProjectEventDetail({
  projectId,
  projectSlug,
  eventId,
}: {
  projectId: string;
  projectSlug: string;
  eventId: string;
}) {
  const query = useEventDecisionPages(projectId, eventId);
  if (!query.data && query.error?.data?.code === 'NOT_FOUND') {
    return <p role="status">History unavailable</p>;
  }
  const event = query.data?.pages[0];
  const decisions = query.data?.pages.flatMap((page) => page.decisions);
  return (
    <>
      {event && (
        <div className="rounded-lg border">
          <EventSummaryRow event={event} />
        </div>
      )}
      <EventHistoryFrame
        title="Automation decisions"
        noun="decisions"
        emptyDescription="History unavailable"
        query={query}
        count={decisions?.length}
      >
        <div className="divide-y rounded-lg border">
          {decisions?.map(({ agentId, agentName, evaluation }) => (
            <EventEvaluationItem
              key={evaluation.id}
              projectSlug={projectSlug}
              agentId={agentId}
              agentName={agentName}
              evaluation={evaluation}
            />
          ))}
        </div>
      </EventHistoryFrame>
    </>
  );
}
