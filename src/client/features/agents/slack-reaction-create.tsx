import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { FieldError } from '@/client/components/field-error';
import { Loading } from '@/client/components/loading';
import { PageSectionTitle } from '@/client/components/page-shell';
import { StatusCallout } from '@/client/components/status-callout';
import { invalidateAgentProjectQueries } from '@/client/data/agent-query-cache';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { createSlackReactionAutomationSchema } from '@/shared/agent-validation';

const selectClassName =
  'h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs focus-ring disabled:opacity-50 md:text-sm';

export function SlackReactionCreate({
  projectId,
  onCancel,
  onCreated,
}: {
  projectId: string;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const id = useId();
  const [selectedConnectionId, setSelectedConnectionId] = useState('');
  const [selectedChannel, setSelectedChannel] = useState<{ connectionId: string; id: string }>();
  const [emoji, setEmoji] = useState('');
  const [prompt, setPrompt] = useState('');
  const create = useCreateSlackReaction();
  const workspaces = trpc.slack.list.useQuery();
  const connections = workspaces.data?.filter((item) => item.isEnabled && item.hasCredentials);
  const connection = connections?.find(
    (item) =>
      item.id === (selectedConnectionId || (connections.length === 1 ? connections[0]?.id : ''))
  );
  const connectionId = connection?.id ?? '';
  const channelId = selectedChannel?.connectionId === connectionId ? selectedChannel.id : '';
  const { channels, options } = useSlackChannels(connectionId);
  const draft = createSlackReactionAutomationSchema.safeParse({
    projectId,
    connectionId,
    channelId,
    emoji,
    prompt,
  });
  const invalidEmoji = draft.error?.issues.some((issue) => issue.path[0] === 'emoji');

  return (
    <section className="max-w-xl space-y-4" aria-labelledby={id}>
      <PageSectionTitle id={id}>Create a Slack reaction automation</PageSectionTitle>
      {workspaces.isLoading && <Loading size="compact" message="Loading Slack workspaces…" />}
      {workspaces.isError && !connections && (
        <StatusCallout
          tone="danger"
          role="alert"
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void workspaces.refetch()}
            >
              Retry Slack workspaces
            </Button>
          }
        >
          Couldn’t load Slack workspaces.
        </StatusCallout>
      )}
      {connections?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Connect a Slack workspace first.{' '}
          <Link
            to="/admin/integrations"
            className="font-medium text-primary underline underline-offset-4"
          >
            Open integration settings
          </Link>
        </p>
      )}
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.success && options.has(channelId) && !create.isPending) {
            create.mutate(draft.data, { onSuccess: (result) => onCreated(result.id) });
          }
        }}
      >
        <fieldset disabled={create.isPending} className="min-w-0 space-y-4">
          {!!connections?.length && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-workspace`}>Slack workspace</Label>
              <select
                id={`${id}-workspace`}
                className={selectClassName}
                value={connectionId}
                onChange={(event) => {
                  setSelectedConnectionId(event.target.value);
                  setSelectedChannel(undefined);
                }}
              >
                <option value="">Choose a workspace</option>
                {connections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              {connection && !connection.hasAppToken && (
                <p className="text-sm text-muted-foreground">
                  Add an app-level token in integration settings before enabling this automation.
                </p>
              )}
            </div>
          )}
          <SlackChannelPicker
            id={`${id}-channel`}
            channels={channels}
            options={options}
            channelId={channelId}
            onChange={(id) => setSelectedChannel({ connectionId, id })}
          />
          <div className="space-y-2">
            <Label htmlFor={`${id}-emoji`}>Emoji name</Label>
            <Input
              id={`${id}-emoji`}
              name="emoji"
              placeholder=":mag:"
              value={emoji}
              aria-invalid={!!emoji && invalidEmoji}
              onChange={(event) => setEmoji(event.target.value)}
            />
            {!!emoji.trim() && invalidEmoji && (
              <p className="text-sm text-destructive">Enter a Slack emoji name, such as mag.</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-prompt`}>
              Prompt{' '}
              <span aria-hidden="true" className="font-normal text-muted-foreground">
                (required)
              </span>
            </Label>
            <Textarea
              id={`${id}-prompt`}
              name="prompt"
              placeholder="Investigate the issue described in the reacted-to message."
              value={prompt}
              required
              maxLength={50_000}
              rows={4}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
        </fieldset>
        <p className="text-sm text-muted-foreground">
          The automation starts paused. Select Enable after saving to verify it in Slack.
        </p>
        {create.error && <FieldError>{create.error.message}</FieldError>}
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={!(draft.success && options.has(channelId))}
            pending={create.isPending}
          >
            Create paused automation
          </Button>
          <Button type="button" variant="outline" onClick={onCancel} disabled={create.isPending}>
            Cancel
          </Button>
        </div>
      </form>
    </section>
  );
}

function useCreateSlackReaction() {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const utils = trpc.useUtils();
  return trpc.automation.createSlackReaction.useMutation({
    meta: { errorToast: false },
    onError: (error) => {
      if (!active.current) {
        toast.error(`Couldn't create Slack reaction automation. ${error.message}`);
      }
    },
    onSuccess: (_result, input) => {
      runInBackground(
        invalidateAgentProjectQueries(utils, input.projectId),
        "Couldn't refresh automations."
      );
      if (!active.current) {
        toast.success('Slack reaction automation created. Enable it from Automations.');
      }
    },
  });
}

function useSlackChannels(connectionId: string) {
  const channels = trpc.slack.channels.useInfiniteQuery(
    { connectionId },
    {
      enabled: !!connectionId,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }
  );
  const options = new Map(
    channels.data?.pages.flatMap((page) => page.channels.map(({ id, name }) => [id, name] as const))
  );
  return { channels, options };
}

function SlackChannelPicker({
  id,
  channels,
  options,
  channelId,
  onChange,
}: ReturnType<typeof useSlackChannels> & {
  id: string;
  channelId: string;
  onChange: (id: string) => void;
}) {
  const channelPrompt = channels.isLoading ? 'Loading channels…' : 'Choose a channel';
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Slack channel</Label>
      <select
        id={id}
        name="channelId"
        className={selectClassName}
        value={channelId}
        disabled={options.size === 0}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{channelPrompt}</option>
        {[...options].map(([channel, name]) => (
          <option key={channel} value={channel}>
            #{name}
          </option>
        ))}
      </select>
      {channels.isError && (
        <StatusCallout tone="danger" role="alert" title="Couldn't load Slack channels">
          {channels.error.message}
        </StatusCallout>
      )}
      {channels.hasNextPage && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          pending={channels.isFetchingNextPage}
          onClick={() => void channels.fetchNextPage()}
        >
          {channels.isFetchNextPageError ? 'Retry more Slack channels' : 'More Slack channels'}
        </Button>
      )}
      {channels.isLoadingError && (
        <Button type="button" size="sm" variant="outline" onClick={() => void channels.refetch()}>
          Retry Slack channels
        </Button>
      )}
      {channels.isSuccess && options.size === 0 && !channels.hasNextPage && (
        <p className="text-sm text-muted-foreground">
          Invite the Slack bot to a channel, then{' '}
          <button
            type="button"
            className="text-primary underline underline-offset-4"
            onClick={() => void channels.refetch()}
          >
            refresh channels
          </button>
          .
        </p>
      )}
    </div>
  );
}
