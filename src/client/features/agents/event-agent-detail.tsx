import { Disclosure } from '@/client/components/disclosure';
import { OutputBlock } from '@/client/components/output-block';
import { PageSectionTitle } from '@/client/components/page-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatEffortLabel, formatModelLabel } from '@/shared/session-option-labels';
import { DescriptionList } from './description-list';
import { EventAgentActivation } from './event-agent-activation';
import { EventAgentDelete } from './event-agent-delete';
import { EventSourceRecovery } from './event-source-reset';
import { describeAutomationState, EventTriggerCard } from './event-trigger-status';
import type { EventAgent } from './types';

type Trigger = EventAgent['retainedTriggers'][number];
/** A retained or configured trigger record, as shown on the detail and in the editor. */
export function TriggerInspection({ trigger }: { trigger: Trigger }) {
  return <EventTriggerCard trigger={trigger} />;
}

function ExecutionSummary({ config }: { config: NonNullable<EventAgent['executionConfig']> }) {
  const rows = [
    ['Provider', config.provider],
    ['Model', config.model && formatModelLabel(config.model)],
    ['Reasoning effort', config.reasoningEffort && formatEffortLabel(config.reasoningEffort)],
  ] as const;
  return (
    <DescriptionList
      className="text-sm"
      rows={rows.map(([label, value]) => [label, value ?? 'Your default'] as const)}
    />
  );
}

export function EventAgentInspection({
  agent,
  archived = false,
  showSourceRecovery = false,
}: {
  agent: EventAgent;
  archived?: boolean;
  /** Offer Reset source for GitHub sources that need recovery (the saved detail only). */
  showSourceRecovery?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-5">
      <section className="space-y-2">
        <h3 className="font-medium">Instructions</h3>
        <p className="whitespace-pre-wrap break-words text-sm">{agent.instructions}</p>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Execution settings</h3>
        {agent.executionConfig ? (
          <>
            <ExecutionSummary config={agent.executionConfig} />
            <Disclosure
              summary="Saved execution settings JSON"
              className="text-xs text-muted-foreground"
              contentClassName="mt-2"
            >
              <OutputBlock tone="none" wrap>
                {JSON.stringify(agent.executionConfig, null, 2)}
              </OutputBlock>
            </Disclosure>
          </>
        ) : (
          <p className="text-sm">
            Execution configuration unavailable. A complete replacement is required.
          </p>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="font-medium">Triggers</h3>
        {showSourceRecovery && <EventSourceRecovery agent={agent} archived={archived} />}
        {agent.configurationMembership === 'UNKNOWN' && (
          <p className="text-sm">
            Exact membership is unknown, including records beyond the retained page. Inspection
            cannot reconstruct an editable specification.
          </p>
        )}
        {agent.configuredTriggers.map((trigger) => (
          <TriggerInspection key={trigger.id} trigger={trigger} />
        ))}
        {agent.configurationMembership === 'KNOWN' && agent.configuredTriggers.length === 0 && (
          <p className="text-sm">No configured triggers</p>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="font-medium">Retained trigger records</h3>
        {agent.retainedTriggers.map((trigger) => (
          <TriggerInspection key={trigger.id} trigger={trigger} />
        ))}
        {agent.retainedTriggers.length === 0 && (
          <p className="text-sm">No retained records on this page</p>
        )}
      </section>
    </div>
  );
}

export function EventAgentDetail({
  agent,
  onEdit,
  onDeleted,
  archived = false,
  saved = false,
  children,
}: {
  agent: EventAgent;
  onEdit: () => void;
  /** Offers Delete; called once the automation is deleted, to return to the list. */
  onDeleted?: (agentId: string) => void;
  archived?: boolean;
  saved?: boolean;
  children?: React.ReactNode;
}) {
  const state = describeAutomationState(agent.configuredTriggers);
  return (
    <div className="min-w-0 space-y-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <PageSectionTitle className="min-w-0 break-words">{agent.name}</PageSectionTitle>
          <Badge variant="secondary">{state}</Badge>
        </div>
        <EventAgentActivation
          key={`${agent.projectId}:${agent.id}`}
          agent={agent}
          archived={archived}
        >
          <Button variant="outline" size="sm" onClick={onEdit} disabled={archived}>
            Edit automation
          </Button>
          {onDeleted && (
            <EventAgentDelete agent={agent} archived={archived} onDeleted={onDeleted} />
          )}
        </EventAgentActivation>
        {archived && (
          <p className="text-sm text-muted-foreground">
            Archived project: saved details are readable; editing, enabling, pausing, resetting a
            source and deleting require an active project.
          </p>
        )}
        <Disclosure
          summary="Details"
          className="text-xs text-muted-foreground"
          contentClassName="mt-2"
        >
          <p className="break-words">
            Event-triggered automation {agent.id} · Definition{' '}
            {agent.isEnabled ? 'enabled' : 'disabled'} · Management revision{' '}
            {agent.managementRevision} · Definition revision {agent.definitionRevision}
          </p>
        </Disclosure>
      </header>
      {saved && (
        <p role="status" className="text-sm">
          Configuration saved.
          {state === 'Paused'
            ? ' The automation is paused. Enable it to start listening.'
            : ' Each trigger’s current state is shown below.'}
        </p>
      )}
      <EventAgentInspection agent={agent} archived={archived} showSourceRecovery />
      {children}
    </div>
  );
}
