import { z } from 'zod';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { AgentSpecification } from '@/shared/agent-proposal';
import { slackReactionSettingsSchema } from '@/shared/schemas/agent-definition.schema';
import type { readSlackReactionDraft } from './slack-reaction-draft';

type Reaction = NonNullable<ReturnType<typeof readSlackReactionDraft>>;
type Settings = NonNullable<AgentSpecification['slackReactionSettings']>;

function ReplyPolicySelect({
  id,
  label,
  value,
  inherit,
  onChange,
}: {
  id: string;
  label: string;
  value: Reaction['config']['replyPolicy'];
  inherit?: boolean;
  onChange: (value: Reaction['config']['replyPolicy']) => void;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      className="focus-ring h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
      value={value}
      onChange={(event) =>
        onChange(z.enum(['INHERIT', 'READ_ONLY', 'THREAD']).parse(event.target.value))
      }
    >
      {inherit && <option value="INHERIT">Use channel default</option>}
      <option value="READ_ONLY">Read only</option>
      <option value="THREAD">Allow thread replies</option>
    </select>
  );
}

export function SlackReactionGroupFields({
  id,
  source,
  sourceNames,
  connections = [],
  settings,
  onSourceChange,
  onSettingsChange,
}: {
  id: string;
  source: Reaction;
  sourceNames: Record<string, string>;
  connections?: readonly { id: string; name: string }[];
  settings?: Settings | null;
  onSourceChange: (connectionId: string, channelId: string) => void;
  onSettingsChange: (settings: Settings) => void;
}) {
  const {
    connectionId,
    config: {
      channelIds: [channelId],
    },
  } = source;
  const channelName = sourceNames[`${connectionId}:${channelId}`];
  const channelPrefix = `${connectionId}:`;
  const current = settings ?? slackReactionSettingsSchema.parse({ version: 1 });
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Slack channel and defaults</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-slack-connection`}>Slack connection ID</Label>
          <Input
            id={`${id}-slack-connection`}
            aria-label="Slack connection ID"
            value={connectionId}
            list={`${id}-slack-connections`}
            onChange={(event) => onSourceChange(event.target.value, '')}
          />
          <datalist id={`${id}-slack-connections`}>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id} label={connection.name} />
            ))}
          </datalist>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-slack-channel`}>Slack channel ID</Label>
          <Input
            id={`${id}-slack-channel`}
            aria-label="Slack channel ID"
            value={channelId}
            list={`${id}-slack-channels`}
            onChange={(event) => onSourceChange(connectionId, event.target.value)}
          />
          <datalist id={`${id}-slack-channels`}>
            {Object.entries(sourceNames)
              .filter(([key]) => key.startsWith(channelPrefix))
              .map(([key, name]) => (
                <option key={key} value={key.slice(channelPrefix.length)} label={name} />
              ))}
          </datalist>
          {channelName && <p className="break-all text-xs text-muted-foreground">{channelName}</p>}
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-slack-policy`}>Default thread replies</Label>
        <ReplyPolicySelect
          id={`${id}-slack-policy`}
          label="Default thread replies"
          value={current.defaultReplyPolicy}
          onChange={(defaultReplyPolicy) => {
            if (defaultReplyPolicy !== 'INHERIT') {
              onSettingsChange({ ...current, defaultReplyPolicy });
            }
          }}
        />
      </div>
      <div className="space-y-2">
        <div className="space-y-1">
          <label className="flex items-start gap-2 text-sm">
            <input
              id={`${id}-slack-forward-thread-replies`}
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              aria-describedby={`${id}-slack-forward-thread-replies-help`}
              checked={current.forwardThreadReplies}
              onChange={(event) =>
                onSettingsChange({ ...current, forwardThreadReplies: event.target.checked })
              }
            />
            Continue in Factory Factory from Slack
          </label>
          <p
            id={`${id}-slack-forward-thread-replies-help`}
            className="pl-6 text-xs text-muted-foreground"
          >
            After the bot posts a notice, human replies in a linked thread go to the original
            session. If the app needs permission to post, add <code>chat:write</code>, reinstall it
            and reconnect the bot in Factory Factory.
          </p>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={current.notifyOutcome}
            onChange={(event) =>
              onSettingsChange({ ...current, notifyOutcome: event.target.checked })
            }
          />
          DM the person who reacted when the run completes or fails
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={current.notifyQuestion}
            onChange={(event) =>
              onSettingsChange({ ...current, notifyQuestion: event.target.checked })
            }
          />
          DM the person who reacted when the agent posts a question
        </label>
      </div>
    </fieldset>
  );
}

export function SlackReactionRuleFields({
  id,
  number,
  source,
  onChange,
}: {
  id: string;
  number: number;
  source: Reaction;
  onChange: (event: string) => void;
}) {
  const { config } = source;
  const update = (fields: Partial<Reaction['config']>) =>
    onChange(JSON.stringify({ ...source, config: { ...config, ...fields } }));
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-emoji`}>Emoji name</Label>
        <Input
          id={`${id}-emoji`}
          aria-label={`Emoji name ${number}`}
          placeholder="mag"
          value={config.emoji}
          onChange={(event) => update({ emoji: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-prompt`}>Prompt template</Label>
        <Textarea
          id={`${id}-prompt`}
          aria-label={`Prompt template ${number}`}
          rows={4}
          value={config.promptTemplate}
          onChange={(event) => update({ promptTemplate: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-reactors`}>Allowed Slack user IDs (optional)</Label>
        <Input
          id={`${id}-reactors`}
          aria-label={`Allowed Slack user IDs ${number}`}
          placeholder="Comma-separated IDs"
          value={config.reactorIds?.join(',') ?? ''}
          onChange={(event) => update({ reactorIds: event.target.value.split(',') })}
        />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={config.includeThread}
          onChange={(event) => update({ includeThread: event.target.checked })}
        />
        Include replies in the starting context
      </label>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-replies`}>Thread replies</Label>
        <ReplyPolicySelect
          id={`${id}-replies`}
          label={`Thread replies for rule ${number}`}
          inherit
          value={config.replyPolicy}
          onChange={(replyPolicy) => update({ replyPolicy })}
        />
      </div>
    </>
  );
}
