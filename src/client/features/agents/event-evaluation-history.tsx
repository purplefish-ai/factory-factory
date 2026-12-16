import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useEventEvaluationPages } from '@/client/data/agent-query-cache';
import { formatDateTime } from '@/client/lib/date-time';
import {
  getProjectEventsPath,
  getProjectAgentRunPath,
  getProjectAgentHistoryPath,
} from '@/client/lib/project-navigation';
import { Badge } from '@/components/ui/badge';
import {
  EventHistoryDetails,
  EventHistoryFrame,
  EventReason,
  EventTime,
} from './event-history-frame';
import { hasEventReasonPhrase } from './event-history-reasons';
import type { EventEvaluation } from './types';

const STATUS: Record<
  EventEvaluation['status'],
  { label: string; variant: 'success' | 'secondary' | 'destructive' }
> = {
  MATCHED: { label: 'Matched', variant: 'success' },
  SKIPPED: { label: 'Skipped', variant: 'secondary' },
  ERROR: { label: 'Error', variant: 'destructive' },
};

function evaluationDetails(evaluation: EventEvaluation) {
  const rows: Array<readonly [string, ReactNode]> = [
    ['Event ID', evaluation.eventId],
    ['Trigger ID', evaluation.triggerId],
  ];
  if (evaluation.runId) {
    rows.push(['Run ID', evaluation.runId]);
  }
  if (evaluation.reasonCode) {
    rows.push(['Reason code', evaluation.reasonCode]);
  }
  rows.push(
    [
      'Revisions',
      `automation ${evaluation.definitionRevision}, trigger ${evaluation.triggerRevision}, activation ${evaluation.activationGeneration}`,
    ],
    ['Attempts', String(evaluation.attemptCount)],
    ['Kept until', formatDateTime(evaluation.expiresAt)]
  );
  return rows;
}

/**
 * Codes whose phrase leaves out what the stored explanation says: which of
 * several cases applied (which label check or source failed), the provider
 * whose classifier is unproven, or the filter length limit.
 */
const REFINED_REASONS: ReadonlySet<string> = new Set([
  'LABEL_MISMATCH',
  'SOURCE_IDENTITY_MISMATCH',
  'QUEUE_OVERFLOW',
  'SEMANTIC_FILTER_PROVIDER_UNPROVEN',
  'SEMANTIC_FILTER_TOO_LONG',
]);

/**
 * The stored explanation, when it says more than the reason phrase. The API
 * returns only system-written sentences, or null for any other stored text.
 */
function addedExplanation({ reasonCode, explanation }: EventEvaluation) {
  if (!explanation) {
    return null;
  }
  const refines =
    reasonCode === null || !hasEventReasonPhrase(reasonCode) || REFINED_REASONS.has(reasonCode);
  return refines ? explanation : null;
}

export function EventEvaluationItem({
  projectSlug,
  agentId,
  agentName,
  evaluation,
  triggerLabel,
  showEventLink = agentName === undefined,
}: {
  projectSlug: string;
  agentId: string;
  agentName?: string;
  evaluation: EventEvaluation;
  triggerLabel?: string;
  showEventLink?: boolean;
}) {
  const status = STATUS[evaluation.status];
  const explanation = addedExplanation(evaluation);
  return (
    <article data-evaluation-id={evaluation.id} className="min-w-0 space-y-2 p-4 text-xs">
      {agentName !== undefined && (
        <Link
          to={getProjectAgentHistoryPath(projectSlug, agentId, 'events')}
          className="inline-block max-w-full break-words text-sm font-medium text-primary hover:underline"
        >
          {agentName}
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant={status.variant}>{status.label}</Badge>
        <EventTime value={evaluation.createdAt} prefix="First evaluated" />
        <span className="min-w-0 break-words">
          Trigger: {triggerLabel ?? <span className="break-all">{evaluation.triggerId}</span>}
        </span>
      </div>
      <EventReason code={evaluation.reasonCode} fallback="No reason was recorded." />
      {explanation && <p className="break-words text-muted-foreground">{explanation}</p>}
      {evaluation.runRelation === 'COALESCED' && <p>Linked to existing run</p>}
      {evaluation.runRelation === 'ASSOCIATED' && <p>Associated run</p>}
      {evaluation.nextAttemptAt && (
        <p>
          <EventTime value={evaluation.nextAttemptAt} prefix="Next attempt" />
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-primary">
        {showEventLink && (
          <Link
            to={getProjectEventsPath(projectSlug, evaluation.eventId)}
            className="hover:underline"
          >
            View event
          </Link>
        )}
        {evaluation.runId && (
          <Link
            to={getProjectAgentRunPath(projectSlug, agentId, evaluation.runId)}
            className="hover:underline"
          >
            View run
          </Link>
        )}
      </div>
      <EventHistoryDetails rows={evaluationDetails(evaluation)} />
    </article>
  );
}

export interface EventEvaluationHistoryProps {
  projectSlug: string;
  projectId: string;
  agentId: string;
  /** Trigger descriptions by trigger ID, so a row can name its trigger. */
  triggerLabels?: Readonly<Record<string, string>>;
}

/** The Events view: why each event matched or was skipped. */
export function EventEvaluationHistory({
  projectSlug,
  projectId,
  agentId,
  triggerLabels,
}: EventEvaluationHistoryProps) {
  const query = useEventEvaluationPages({ projectId, agentId });
  const evaluations = query.data?.pages.flatMap((page) => page.items);
  return (
    <EventHistoryFrame
      title="Event history"
      noun="events"
      emptyDescription="Events appear here once a trigger decides whether to run them."
      query={query}
      count={evaluations?.length}
    >
      <div className="divide-y rounded-lg border">
        {evaluations?.map((evaluation) => (
          <EventEvaluationItem
            key={evaluation.id}
            projectSlug={projectSlug}
            agentId={agentId}
            evaluation={evaluation}
            triggerLabel={triggerLabels?.[evaluation.triggerId]}
          />
        ))}
      </div>
    </EventHistoryFrame>
  );
}
