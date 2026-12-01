import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useParams } from 'react-router';
import type { z } from 'zod';
import { ZodError } from 'zod';
import { Loading } from '@/client/components/loading';
import { invalidateSavedAgentQueries } from '@/client/lib/agent-query-cache';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import { getProjectAgentPath } from '@/client/lib/project-navigation';
import { trpc } from '@/client/lib/trpc';
import { ensureWorkspaceDetail } from '@/client/lib/workspace-queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  type AgentProposal,
  type AgentProposalReference,
  type createAgentFromProposalSchema,
} from '@/shared/agent-proposal';
import { SLACK_REACTION_DEFAULT_INSTRUCTIONS } from '@/shared/schemas/agent-definition.schema';

type CreateInput = z.infer<typeof createAgentFromProposalSchema>;
import { draftFrom, reconcileDraft, specificationFromDraft } from './agent-proposal-draft';
import { AgentTriggerEditor } from './agent-trigger-editor';
import {
  firstSlackReaction,
  moveSlackReactionRules,
  newSlackReactionRule,
} from './slack-reaction-draft';
import { SlackReactionGroupFields } from './slack-reaction-fields';

type EditorProps = {
  proposal: AgentProposal;
  onCreate: (input: CreateInput) => Promise<AgentProposal>;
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
    let input: CreateInput;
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
        <p className="text-xs text-muted-foreground">
          {accepted
            ? 'Configuration saved. This automation was created paused; enable it on the Automations page. Changing its instructions or execution settings pauses every event, and changing an event pauses that event, until you enable it again.'
            : 'Review or edit the configuration, then create your automation. It is created paused; enable it on the Automations page. GitHub issue rules can run for labeled or reopened issues.'}
        </p>
      </div>
      {accepted && !editing ? (
        <AcceptedProposalSummary
          proposal={accepted}
          projectSlug={props.projectSlug}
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
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">Execution settings</summary>
              <Textarea
                aria-label="Execution settings"
                className="mt-2 font-mono text-xs"
                value={draft.executionConfig}
                onChange={(event) => setDraft({ ...draft, executionConfig: event.target.value })}
                rows={5}
              />
            </details>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {stale ? (
            <div className="space-y-2">
              <p role="status" className="text-sm">
                A newer proposal is available. Load it to combine it with your edits; review any
                fields you both changed.
              </p>
              <LatestProposalButton eventConflict={eventConflict} onLoad={loadLatest} />
            </div>
          ) : (
            <Button type="submit" pending={busy} pendingLabel="Saving…">
              {accepted ? 'Save changes' : 'Create automation'}
            </Button>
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
          <p key={key} className="break-words text-muted-foreground">
            {trigger.type === 'SLACK_REACTION' && `:${trigger.config.emoji}: `}
            {trigger.description}
          </p>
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
  const { id, slug } = useParams<{ id: string; slug: string }>();
  const input = { workspaceId: reference.workspaceId, proposalId: reference.proposalId };
  const query = trpc.automation.getProposal.useQuery(input);
  // The editor shows save failures inline beside the draft.
  const mutation = trpc.automation.create.useMutation({ meta: { errorToast: false } });
  const update = trpc.automation.update.useMutation({ meta: { errorToast: false } });
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const { refetch } = query;
  useEffect(() => {
    if (reference.revision && query.data && reference.revision > query.data.revision) {
      void refetch();
    }
  }, [reference.revision, query.data, refetch]);
  if (!query.data) {
    return query.error ? (
      <p role="alert" className="my-3 text-sm">
        {query.error.data?.code === 'NOT_FOUND'
          ? 'This automation proposal is no longer available. Deleting a saved automation also deletes the proposal that created it.'
          : query.error.message}
      </p>
    ) : (
      <Loading size="compact" message="Loading automation proposal…" className="my-3" />
    );
  }
  return (
    <AgentProposalEditor
      proposal={query.data}
      projectSlug={id === reference.workspaceId ? slug : undefined}
      onCreate={async (value) => {
        let projectId: string;
        try {
          const owner = await ensureWorkspaceDetail(
            queryClient,
            utils.client,
            reference.workspaceId
          );
          if (!owner?.projectId) {
            throw new Error('Missing authoring workspace project.');
          }
          projectId = owner.projectId;
        } catch {
          throw new Error(
            "Couldn't load the authoring workspace project. Reload this proposal before saving."
          );
        }
        let result: AgentProposal;
        try {
          result = await (query.data?.agentDefinitionId ? update : mutation).mutateAsync(value);
        } catch (error) {
          await refetch();
          throw error;
        }
        utils.automation.getProposal.setData(input, result);
        if (result.agentDefinitionId) {
          await invalidateSavedAgentQueries(utils, projectId, result.agentDefinitionId);
        }
        return result;
      }}
    />
  );
}
