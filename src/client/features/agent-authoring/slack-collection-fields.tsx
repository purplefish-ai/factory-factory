import { z } from 'zod';
import { Disclosure } from '@/client/components/disclosure';
import { FieldError } from '@/client/components/field-error';
import { StatusCallout } from '@/client/components/status-callout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { collectionFor, type SlackCollection } from '@/shared/agent-collection';
import {
  slackCollectionSchema,
  type AgentTriggerInput,
} from '@/shared/schemas/agent-definition.schema';

const defaults: SlackCollection = { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 };
const groupBy = slackCollectionSchema.shape.groupBy;
const openingRule =
  'If you set a keyword, only the opening message needs it. Eligible continuations restart the quiet period until the maximum wait.';
const warning = 'Channel grouping can combine unrelated conversations from different people.';

// Keep all other settings verbatim. Empty numeric inputs stay editable until
// the shared collection schema validates the complete draft.
const seconds = z.number().nullable();
const collectionDraft = z.strictObject({ groupBy, quietSeconds: seconds, maxSeconds: seconds });
const slackDraft = z.looseObject({
  type: z.literal('SLACK_MESSAGE'),
  config: z.looseObject({ collection: collectionDraft.optional() }),
});

function GroupingExample() {
  return (
    <>
      <p>
        Sam posts a request and a separate correction. Lee replies to the request. Assume each
        message could open a group.
      </p>
      <p>
        <strong>Thread</strong> groups the request and reply. <strong>Sender</strong> groups Sam’s
        two posts and keeps replies separate by thread and sender. <strong>Channel</strong> groups
        all three.
      </p>
    </>
  );
}

export function SlackCollectionSummary({ trigger }: { trigger: AgentTriggerInput }) {
  const collection = collectionFor(trigger);
  if (!collection) {
    return null;
  }
  return (
    <div className="space-y-1 text-xs">
      <p>
        Group by {collection.groupBy.toLowerCase()} · {collection.quietSeconds}s of quiet ·{' '}
        {collection.maxSeconds}s maximum
      </p>
      <Disclosure
        summary="How messages are grouped"
        contentClassName="mt-1 space-y-1 text-muted-foreground"
      >
        <p>{openingRule}</p>
        <GroupingExample />
      </Disclosure>
      {trigger.filterInstructions && <p>The natural-language filter applies to the whole group.</p>}
      {collection.groupBy === 'CHANNEL' && (
        <StatusCallout tone="warning" size="sm">
          {warning}
        </StatusCallout>
      )}
    </div>
  );
}

export function SlackCollectionFields({
  id,
  fields,
  savedCollection,
  triggerCount,
  onChange,
}: {
  id: string;
  fields: unknown;
  savedCollection?: SlackCollection;
  triggerCount: number;
  onChange: (value: string) => void;
}) {
  const draft = slackDraft.safeParse(fields).data;
  const collection = draft ? draft.config.collection : savedCollection;
  const multiple = triggerCount !== 1;
  const update = (next?: z.infer<typeof collectionDraft>) => {
    if (draft) {
      onChange(
        JSON.stringify({ ...draft, config: { ...draft.config, collection: next } }, null, 2)
      );
    }
  };
  const error = collection && slackCollectionSchema.safeParse(collection).error;
  return (
    <div className="min-w-0 space-y-2 border-t pt-3 text-xs">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-primary"
          checked={!!collection}
          disabled={!draft || (multiple && !collection)}
          aria-describedby={`${id}-help`}
          onChange={(event) => update(event.target.checked ? defaults : undefined)}
        />
        Group Slack messages
      </label>
      <p id={`${id}-help`} className="text-muted-foreground">
        {!draft
          ? 'Check the JSON in Event settings before editing grouping.'
          : multiple
            ? 'Grouping requires exactly one trigger. Remove other events or turn off grouping.'
            : collection
              ? openingRule
              : 'Process each message immediately, or wait for a pause and consider related messages together.'}
      </p>
      {collection && !multiple && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-group`}>Group by</Label>
            <select
              id={`${id}-group`}
              disabled={!draft}
              aria-describedby={`${id}-examples`}
              className="focus-ring h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base md:text-sm"
              value={collection.groupBy}
              onChange={(event) =>
                update({ ...collection, groupBy: groupBy.parse(event.target.value) })
              }
            >
              <option value="THREAD">Thread</option>
              <option value="SENDER">Sender</option>
              <option value="CHANNEL">Channel</option>
            </select>
          </div>
          <div id={`${id}-examples`} className="space-y-1 text-muted-foreground">
            <GroupingExample />
            <p>
              Any natural-language filter applies to the whole group. Provider support is checked
              during validation.
            </p>
            {collection.groupBy === 'CHANNEL' && (
              <StatusCallout tone="warning" size="sm">
                {warning}
              </StatusCallout>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['quietSeconds', 'quiet', 'Quiet period'],
                ['maxSeconds', 'max', 'Maximum wait'],
              ] as const
            ).map(([field, suffix, label]) => (
              <div key={field} className="min-w-0 space-y-1.5">
                <Label htmlFor={`${id}-${suffix}`}>{label} (seconds)</Label>
                <Input
                  id={`${id}-${suffix}`}
                  type="number"
                  disabled={!draft}
                  required
                  aria-invalid={error?.issues.some((issue) => issue.path[0] === field)}
                  aria-describedby={error && `${id}-error`}
                  min={1}
                  max={600}
                  value={collection[field] ?? ''}
                  onChange={(event) =>
                    update({
                      ...collection,
                      [field]: event.target.value === '' ? null : event.target.valueAsNumber,
                    })
                  }
                />
              </div>
            ))}
          </div>
          {error && (
            <FieldError id={`${id}-error`} size="sm">
              Use whole seconds from 1 to 600. The quiet period cannot exceed the maximum wait.
            </FieldError>
          )}
        </>
      )}
    </div>
  );
}
