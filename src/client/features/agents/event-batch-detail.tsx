import { Link, useSearchParams } from 'react-router';
import { Timestamp } from '@/client/components/timestamp';
import { getProjectAgentHistoryPath, getProjectEventsPath } from '@/client/lib/project-navigation';
import { Badge } from '@/components/ui/badge';
import type { EventBatch } from '@/shared/automation-event-history';
import { EventEvaluationItem } from './event-evaluation-history';
import { EventSourceLink } from './event-history-frame';

const closure: Record<NonNullable<EventBatch['closeReason']>, string | null> = {
  QUIET: 'Quiet period elapsed',
  MAXIMUM: 'Maximum wait reached',
  SIZE: 'Size limit reached',
  CANCELLED: null,
};

function BatchTimes({ batch }: { batch: EventBatch }) {
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2">
      {[
        ['Last received', batch.lastReceivedAt],
        ['Expected deadline', batch.readyAt],
        ['Hard limit', batch.maximumWaitUntil],
        ['Closed', batch.closedAt],
      ].map(
        ([label, time]) =>
          time && (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">
                <Timestamp value={time} format="datetime" precision="second" />
              </dd>
            </div>
          )
      )}
    </dl>
  );
}

/** The server orders the conversation by Slack time. Position records receipt order. */
export function EventBatchDetail({
  batch,
  projectSlug,
  eventId,
}: {
  batch: EventBatch;
  projectSlug: string;
  eventId: string;
}) {
  const [search] = useSearchParams();
  const collecting = batch.status === 'COLLECTING';
  const reason = batch.closeReason && closure[batch.closeReason];
  const evaluation = batch.decision?.evaluation;
  return (
    <section aria-label={`Slack group for ${batch.agentName}`} className="min-w-0 text-xs">
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={getProjectAgentHistoryPath(projectSlug, batch.agentId, 'events')}
            className="min-w-0 break-words text-sm font-medium text-primary hover:underline"
          >
            {batch.agentName}
          </Link>
          <Badge variant={collecting ? 'info' : 'secondary'}>
            {collecting ? 'Collecting' : batch.status === 'SEALED' ? 'Sealed' : 'Cancelled'}
          </Badge>
          {reason && <span>{reason}</span>}
        </div>
        <BatchTimes batch={batch} />
        {collecting && (
          <p className="text-muted-foreground">
            New messages can extend the deadline up to the hard limit. Evaluation follows
            collection.
          </p>
        )}
        <div>
          <h4 className="font-medium">Messages in Slack order ({batch.members.length})</h4>
          <ol className="mt-1 divide-y rounded-md border">
            {batch.members.map((member) => {
              const current = member.id === eventId;
              const label = member.role === 'TRIGGER' ? 'Opening message' : 'Continuation';
              return (
                <li
                  key={member.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 aria-[current=true]:bg-muted/50"
                  aria-current={current || undefined}
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {current ? (
                      <span className="font-medium">{label} · This event</span>
                    ) : (
                      <Link
                        to={getProjectEventsPath(projectSlug, member.id, search)}
                        className="text-primary hover:underline"
                      >
                        {label} <span className="sr-only">received #{member.position}</span>
                      </Link>
                    )}
                    <Timestamp value={member.occurredAt} format="datetime" precision="second" />
                    <span className="text-muted-foreground">
                      Received #{member.position} ·{' '}
                      <Timestamp value={member.receivedAt} format="time" precision="second" />
                    </span>
                  </div>
                  <EventSourceLink event={member} />
                </li>
              );
            })}
          </ol>
        </div>
        {batch.status === 'SEALED' && !evaluation && <p role="status">Decision pending</p>}
        {batch.status === 'SEALED' && evaluation?.status === 'MATCHED' && !evaluation.runId && (
          <p role="status">Waiting for a run</p>
        )}
      </div>
      {evaluation && (
        <div className="border-t">
          <EventEvaluationItem
            projectSlug={projectSlug}
            agentId={batch.agentId}
            triggerLabel={batch.decision?.triggerLabel}
            evaluation={evaluation}
            showEventLink={false}
          />
        </div>
      )}
    </section>
  );
}
