import { SlackCollectionSummary } from '@/client/features/agent-authoring';
import type { SavedAgentSpecification } from '@/shared/agent-management';
import { formatEffortLabel, formatModelLabel } from '@/shared/session-option-labels';
import type { EventDraftValidation, EventProjectSources } from './types';

export function EventDraftPreview({
  preview,
}: {
  preview: EventDraftValidation & { specification?: SavedAgentSpecification };
}) {
  const execution = preview.execution;
  return (
    <section aria-label="Draft preview" className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
      <h3 className="font-medium">Draft preview</h3>
      <p>This preview grants no activation, execution or account authority.</p>
      {preview.triggers.map(({ index, capability }) => {
        const trigger = preview.specification?.triggers[index];
        return (
          <div key={index} className="space-y-1">
            <p>
              Event {index + 1} · {capability.status} · {capability.explanation}
            </p>
            {trigger && <SlackCollectionSummary trigger={trigger} />}
          </div>
        );
      })}
      {execution.status === 'VALIDATED' ? (
        <dl className="space-y-1 break-words">
          <div>
            <dt>Provider</dt>
            <dd>
              {execution.intent.provider} · {execution.intent.providerIntent}
            </dd>
          </div>
          <div>
            <dt>Requested model</dt>
            <dd>
              {formatModelLabel(execution.intent.requestedModel)} · {execution.intent.modelIntent}
            </dd>
          </div>
          <div>
            <dt>Confirmed model</dt>
            <dd>{formatModelLabel(execution.intent.model)}</dd>
          </div>
          <div>
            <dt>Resolved effort</dt>
            <dd>
              {execution.intent.reasoningEffort
                ? formatEffortLabel(execution.intent.reasoningEffort)
                : 'None (null)'}{' '}
              · {execution.intent.effortIntent}
            </dd>
          </div>
          <div>
            <dt>Effort normalization</dt>
            <dd>{execution.intent.effortNormalization}</dd>
          </div>
        </dl>
      ) : (
        <p role="status">
          {execution.status}: {execution.explanation}
          {execution.status === 'UNAVAILABLE'
            ? ' Retry validation when discovery is available.'
            : ''}
        </p>
      )}
    </section>
  );
}
export function EventSourcesPreview({ sources }: { sources: EventProjectSources }) {
  return (
    <section
      aria-label="Project sources"
      className="min-w-0 space-y-2 rounded-lg border p-3 text-sm"
    >
      <h3 className="font-medium">Project sources</h3>
      {'error' in sources.github ? (
        <p>GitHub: {sources.github.error}</p>
      ) : (
        <p className="break-words">
          GitHub: {sources.github.repository.name} ·{' '}
          {sources.github.repository.labels.join(', ') || 'No labels'}
        </p>
      )}
      {sources.slack.connections.map((connection) => (
        <p key={connection.id} className="break-words">
          Slack: {connection.name} · {connection.id}
        </p>
      ))}
      {sources.slack.channels?.map((channel) => (
        <p key={channel.id}>
          {channel.name} · {channel.id}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        Names and stored IDs do not prove access. Validate the current complete draft explicitly.
      </p>
    </section>
  );
}
