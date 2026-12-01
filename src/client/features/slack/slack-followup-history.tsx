import type { z } from 'zod';
import { formatDateTime, toDateTimeIso } from '@/client/lib/date-time';
import { Badge } from '@/components/ui/badge';
import type { slackFollowupHistoryItemSchema } from '@/shared/slack-connection';

export type SlackFollowupHistoryEntry = z.infer<typeof slackFollowupHistoryItemSchema>;

const statusLabels: Record<SlackFollowupHistoryEntry['status'], string> = {
  PENDING: 'Queued',
  PROCESSING: 'Sending',
  DELIVERED: 'Sent to session',
  SKIPPED: 'Skipped',
  UNCERTAIN: 'Delivery unconfirmed',
};

const reasonLabels = new Map([
  ['SLACK_FOLLOWUP_AMBIGUOUS', 'Multiple FF workspaces match this thread. Continue in FF.'],
  ['SLACK_FOLLOWUP_NO_WORKSPACE', 'No active FF workspace is linked to this thread.'],
  ['SLACK_FOLLOWUP_NO_DESTINATION', 'No active FF workspace is linked to this thread.'],
  ['SLACK_FOLLOWUP_NOTICE_REQUIRED', 'Forwarding starts after the bot posts a notice.'],
  ['SLACK_FOLLOWUP_BEFORE_NOTICE', 'This reply came before the forwarding notice.'],
  ['SLACK_FOLLOWUP_EMPTY_MESSAGE', 'The reply had no message text.'],
  ['SLACK_FOLLOWUP_SENDER_NOT_ALLOWED', 'Check the rule’s allowed Slack user IDs.'],
  ['SLACK_FOLLOWUP_ROUTE_CHANGED', 'The link changed. Continue in the original FF session.'],
  ['ROUTE_UNAVAILABLE', 'The link is unavailable. Continue in the original FF session.'],
  ['SESSION_NOT_READY', 'Waiting for the original FF session.'],
  ['AUTHORITY_UNAVAILABLE', 'Waiting to confirm the linked workspace and session.'],
  ['PROMPT_NOT_SENT', 'Waiting to retry delivery.'],
  ['SLACK_FOLLOWUP_EXPIRED', 'Delivery expired. Continue in the original FF session.'],
  [
    'SLACK_FOLLOWUP_INVALID',
    'The reply record couldn’t be read. Continue in the original FF session.',
  ],
  [
    'SLACK_FOLLOWUP_DISPATCH_UNCONFIRMED',
    'Factory Factory couldn’t confirm the turn. Check the original FF session before retrying.',
  ],
  [
    'PROVIDER_OUTCOME_UNCERTAIN',
    'The agent provider’s response was inconclusive. Check the original FF session before retrying.',
  ],
]);
const statusHints = new Map([
  ['SKIPPED', 'Check the thread link and automation settings.'],
  ['UNCERTAIN', 'Check the original FF session before retrying.'],
]);

export function SlackFollowupHistory({
  entries,
  hasError,
}: {
  entries?: readonly SlackFollowupHistoryEntry[];
  hasError?: boolean;
}) {
  if (!(entries?.length || hasError)) {
    return null;
  }

  return (
    <section aria-label="Recent Slack thread replies" className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">Recent Slack thread replies</h3>
      {hasError && (
        <p className="text-xs text-muted-foreground">Couldn’t load recent Slack replies.</p>
      )}
      {!!entries?.length && (
        <ul className="max-h-80 divide-y overflow-y-auto">
          {entries.map((entry) => {
            const reason = reasonLabels.get(entry.reason ?? '') ?? statusHints.get(entry.status);
            return (
              <li key={entry.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <Badge variant={entry.status === 'UNCERTAIN' ? 'warning' : 'outline'}>
                    {statusLabels[entry.status]}
                  </Badge>
                  <span>
                    {/^[CG][A-Z0-9]{1,31}$/.test(entry.channelId)
                      ? `Channel ${entry.channelId}`
                      : 'Unknown channel'}
                  </span>
                  <time dateTime={toDateTimeIso(entry.createdAt)} className="text-muted-foreground">
                    {formatDateTime(entry.createdAt)}
                  </time>
                </div>
                {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
