import { useId, useRef, useState } from 'react';
import { ZodError } from 'zod';
import { Disclosure } from '@/client/components/disclosure';
import { FieldError } from '@/client/components/field-error';
import { Loading } from '@/client/components/loading';
import { StatusCallout } from '@/client/components/status-callout';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import { getProjectAgentPath } from '@/client/lib/project-navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { AgentProposal, AgentProposalReference } from '@/shared/agent-proposal';
import { SLACK_REACTION_DEFAULT_INSTRUCTIONS } from '@/shared/schemas/agent-definition.schema';
import { draftFrom, reconcileDraft, specificationFromDraft } from './agent-proposal-draft';
import { AgentTriggerEditor } from './agent-trigger-editor';
import { SlackCollectionSummary } from './slack-collection-fields';
import {
  firstSlackReaction,
  moveSlackReactionRules,
  newSlackReactionRule,
} from './slack-reaction-draft';
import { SlackReactionGroupFields } from './slack-reaction-fields';
import { type CreateAgentFromProposalInput, useAgentProposal } from './use-agent-proposal';

type EditorProps = {
  proposal: AgentProposal;
  onCreate: (input: CreateAgentFromProposalInput) => Promise<AgentProposal>;
  projectSlug?: string;
};
function heading(hasAgent: boolean, editing: boolean) {
  if (!hasAgent) {
    return 'Proposed automation';
  }
  return editing ? 'Edit automation' : 'Automation created';
}

function describeDraftError(failure: unknown, draft: ReturnType<typeof draftFrom>) {
  if (failure instanceof ZodError && firstSlackReaction(draft.triggers)) {
    return failure.issues[0]?.message ?? 'Check the Slack reaction rules.';
  }
  return 'Check the name, instructions, and event settings. Event settings must be valid configuration JSON.';
}

function originalTrigger(proposal: AgentProposal, key: string, index: number) {
  const triggers = proposal.specification.triggers;
  const positional = triggers[index];
  return (
    triggers.find((trigger) => trigger.id === key) ?? (positional?.id ? undefined : positional)
  );
}

function useProposalEditor({ proposal, onCreate }: EditorProps) {
  const [draft, setDraft] = useState(() => draftFrom(proposal));
  const [created, setCreated] = useState<AgentProposal>();
  // onCreate spans the project lookup, the mutation and the cache updates after
  // it, so the editor owns its busy state; the ref blocks a second submit before
  // the busy render commits.
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [eventConflict, setEventConflict] = useState(false);
  const latest = created && created.revision >= proposal.revision ? created : proposal;
  const accepted = latest.agentDefinitionId ? latest : null;
  const stale = draft.revision !== latest.revision;
  const updateTrigger = (
    index: number,
    field: 'description' | 'filterInstructions' | 'event',
    value: string
  ) =>
    setDraft((current) => ({
      ...current,
      triggers: current.triggers.map((trigger, i) =>
        i === index ? { ...trigger, [field]: value } : trigger
      ),
    }));

  async function create() {
    if (submitting.current || stale) {
      return;
    }
    setError(undefined);
    let input: CreateAgentFromProposalInput;
    try {
      input = {
        workspaceId: proposal.workspaceId,
        proposalId: proposal.id,
        revision: draft.revision,
        specification: specificationFromDraft(draft),
      };
    } catch (failure) {
      setError(describeDraftError(failure, draft));
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      setCreated(await onCreate(input));
      setEditing(false);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Couldn't create this automation. Try again."
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function loadLatest(discardLocalEvents = false) {
    try {
      setDraft(reconcileDraft(draft, latest, discardLocalEvents));
      setError(undefined);
      setEventConflict(false);
    } catch (error) {
      setEventConflict(true);
      setError(
        error instanceof Error
          ? error.message
          : 'Review your local event edits before loading the latest proposal.'
      );
    }
  }
  return {
    draft,
    setDraft,
    latest,
    accepted,
    stale,
    updateTrigger,
    create,
    busy,
    error,
    setError,
    editing,
    setEditing,
    eventConflict,
    loadLatest,
  };
}

export function AgentProposalEditor(props: EditorProps) {
  const id = useId();
  const {
    draft,
    setDraft,
    latest,
    accepted,
    stale,
    updateTrigger,
    create,
    busy,
    error,
    setError,
    editing,
    setEditing,
    eventConflict,
    loadLatest,
  } = useProposalEditor(props);
  const reaction = firstSlackReaction(draft.triggers);
  return (
    <section
      aria-label="Automation configuration"
      className="my-3 min-w-0 rounded-xl border bg-card p-4 text-card-foreground shadow-sm"
    >
      <div className="mb-4 space-y-1">
        <h3 className="text-base font-semibold">{heading(Boolean(accepted), editing)}</h3>
        {latest.targetProject && (
          <p className="text-sm">
            For project <strong className="break-words">{latest.targetProject.name}</strong> (
            <span className="break-words">{latest.targetProject.slug}</span>)
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {accepted
            ? 'Configuration saved. This automation was created paused; enable it on the Automations page. Changing its instructions or execution settings pauses every event, and changing an event pauses that event, until you enable it again.'
            : 'Review or edit the configuration before saving. GitHub issue rules can run for labeled or reopened issues.'}
        </p>
      </div>
      {accepted && !editing ? (
        <AcceptedProposalSummary
          proposal={accepted}
          projectSlug={latest.targetProject?.slug ?? props.projectSlug}
          onEdit={() => {
            setDraft(draftFrom(latest));
            setEditing(true);
            setError(undefined);
          }}
        />
      ) : (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <fieldset disabled={busy || stale} className="min-w-0 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                aria-label="Name"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-instructions`}>
                {reaction ? 'Shared instructions (optional)' : 'What the automation should do'}
              </Label>
              <Textarea
                id={`${id}-instructions`}
                aria-label="Instructions"
                value={draft.instructions}
                onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
                rows={4}
              />
            </div>
            {reaction && (
              <SlackReactionGroupFields
                id={id}
                source={reaction}
                sourceNames={latest.sourceNames}
                settings={draft.slackReactionSettings}
                onSourceChange={(connectionId, channelId) =>
                  setDraft((current) => ({
                    ...current,
                    triggers: moveSlackReactionRules(current.triggers, connectionId, channelId),
                  }))
                }
                onSettingsChange={(slackReactionSettings) =>
                  setDraft((current) => ({ ...current, slackReactionSettings }))
                }
              />
            )}
            {draft.triggers.map((trigger, index) => (
              <div key={trigger.key} className="space-y-2">
                <AgentTriggerEditor
                  triggerCount={draft.triggers.length}
                  trigger={trigger}
                  original={originalTrigger(latest, trigger.key, index)}
                  index={index}
                  id={id}
                  sourceNames={latest.sourceNames}
                  onChange={(field, value) => updateTrigger(index, field, value)}
                />
                {reaction && draft.triggers.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        triggers: current.triggers.filter((item) => item.key !== trigger.key),
                      }))
                    }
                  >
                    Remove rule {index + 1}
                  </Button>
                )}
              </div>
            ))}
            {reaction && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={draft.triggers.length >= 20}
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    triggers: [...current.triggers, newSlackReactionRule(reaction)],
                  }))
                }
              >
                Add emoji rule
              </Button>
            )}
            <Disclosure summary="Execution settings" className="text-xs" contentClassName="mt-2">
              <Textarea
                aria-label="Execution settings"
                className="font-mono text-xs"
                value={draft.executionConfig}
                onChange={(event) => setDraft({ ...draft, executionConfig: event.target.value })}
                rows={5}
              />
            </Disclosure>
          </fieldset>
          {error && <FieldError>{error}</FieldError>}
          {stale ? (
            <div className="space-y-2">
              <p role="status" className="text-sm">
                A newer proposal is available. Load it to combine it with your edits; review any
                fields you both changed.
              </p>
              <LatestProposalButton eventConflict={eventConflict} onLoad={loadLatest} />
            </div>
          ) : (
            <div className="space-y-2">
              {!accepted && (
                <p className="text-sm text-muted-foreground">
                  This automation is created paused. Choose Enable on the Automations page to start
                  listening for events.
                </p>
              )}
              <Button type="submit" pending={busy} pendingLabel="Saving…">
                {accepted ? 'Save changes' : 'Create paused automation'}
              </Button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}

function AcceptedProposalSummary({
  proposal,
  projectSlug,
  onEdit,
}: {
  proposal: AgentProposal;
  projectSlug?: string;
  onEdit: () => void;
}) {
  const { agentDefinitionId, specification } = proposal;
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium break-words">{specification.name}</p>
      {specification.instructions !== SLACK_REACTION_DEFAULT_INSTRUCTIONS && (
        <p className="whitespace-pre-wrap break-words">{specification.instructions}</p>
      )}
      {withOccurrenceKeys(specification.triggers, (trigger) => trigger.description).map(
        ({ item: trigger, key }) => (
          <div key={key} className="break-words text-muted-foreground">
            {trigger.type === 'SLACK_REACTION' && `:${trigger.config.emoji}: `}
            {trigger.description}
            <SlackCollectionSummary trigger={trigger} />
          </div>
        )
      )}
      <div className="flex flex-wrap gap-2">
        {projectSlug && agentDefinitionId && (
          <Button asChild variant="outline">
            <a href={getProjectAgentPath(projectSlug, agentDefinitionId, 'event')}>
              Manage automation
            </a>
          </Button>
        )}
        <Button type="button" variant="outline" onClick={onEdit}>
          Edit automation
        </Button>
      </div>
    </div>
  );
}

function LatestProposalButton({
  eventConflict,
  onLoad,
}: {
  eventConflict: boolean;
  onLoad: (discard: boolean) => void;
}) {
  return (
    <Button type="button" onClick={() => onLoad(eventConflict)}>
      {eventConflict ? 'Discard local event edits and load latest' : 'Load latest proposal'}
    </Button>
  );
}

export function AgentProposalCard({ reference }: { reference: AgentProposalReference }) {
  const { proposal, error, projectSlug, save } = useAgentProposal(reference);
  if (!proposal) {
    const missing = error?.data?.code === 'NOT_FOUND';
    return error ? (
      // A deleted proposal is a plain notice; any other failure is an error.
      <StatusCallout
        role={missing ? 'status' : 'alert'}
        tone={missing ? 'info' : 'danger'}
        className="my-3"
      >
        {missing
          ? 'This automation proposal is no longer available. Deleting a saved automation also deletes the proposal that created it.'
          : error.message}
      </StatusCallout>
    ) : (
      <Loading size="compact" message="Loading automation proposal…" className="my-3" />
    );
  }
  return <AgentProposalEditor proposal={proposal} projectSlug={projectSlug} onCreate={save} />;
}
