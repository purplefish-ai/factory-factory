import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { StatusCallout } from '@/client/components/status-callout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { EventRun } from './types';

type Delivery = NonNullable<EventRun['slackDeliveries']>[number];
const STATUS: Record<Delivery['status'], string> = {
  SENDING: 'Sending',
  SENT: 'Sent',
  RETRYABLE: 'Waiting to retry',
  FAILED: 'Delivery failed',
  UNCERTAIN: 'Unable to confirm delivery',
  REVIEWED: 'Reviewed',
  SUPPRESSED: 'Skipped',
};
const STATUS_VARIANT: Partial<Record<Delivery['status'], 'destructive' | 'warning'>> = {
  FAILED: 'destructive',
  UNCERTAIN: 'warning',
};

function labelFor(delivery: Delivery): string {
  if (delivery.lane === 'FOLLOWUP_NOTICE') {
    return 'Slack reply forwarding notice';
  }
  if (delivery.lane === 'OUTCOME_DM') {
    return 'Outcome DM';
  }
  if (delivery.lane === 'QUESTION_DM') {
    return 'Question DM';
  }
  if (delivery.kind === 'QUESTION') {
    return 'Thread question';
  }
  return delivery.kind === 'FINAL' ? 'Final thread reply' : 'Thread finding';
}

export function slackPermalink(value?: string | null) {
  if (!value) {
    return null;
  }
  try {
    const { protocol, hostname } = new URL(value);
    return protocol === 'https:' && (hostname === 'slack.com' || hostname.endsWith('.slack.com'))
      ? value
      : null;
  } catch {
    return null;
  }
}

function DeliveryReviewAction({
  isNotice,
  pending,
  onClick,
}: {
  isNotice: boolean;
  pending?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">
        Check the Slack thread first.
        {isNotice && ' This posts a new forwarding notice.'}
      </span>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onClick}>
        {isNotice ? 'Post a new notice' : 'Mark reviewed'}
      </Button>
    </div>
  );
}

export function EventRunSlackDeliveries({
  deliveries,
  onReview,
  pending,
  error,
}: {
  deliveries: readonly Delivery[];
  onReview?: (deliveryId: string) => void;
  pending?: boolean;
  error?: string;
}) {
  return (
    <div className="space-y-2">
      <p className="font-medium">Slack delivery</p>
      <ul aria-label="Slack delivery" className="space-y-2">
        {deliveries.map((delivery) => {
          const isNotice = delivery.lane === 'FOLLOWUP_NOTICE';
          const permalink =
            (delivery.lane === 'THREAD' || isNotice) && delivery.status === 'SENT'
              ? slackPermalink(delivery.permalink)
              : null;
          const mayReview =
            (delivery.lane === 'THREAD' || isNotice) && delivery.status === 'UNCERTAIN' && onReview;
          return (
            <li key={delivery.id} className="space-y-1.5 rounded-md border p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span>{labelFor(delivery)}</span>
                <Badge
                  variant={STATUS_VARIANT[delivery.status] ?? 'outline'}
                  title={delivery.reasonCode ?? undefined}
                >
                  {STATUS[delivery.status]}
                </Badge>
                {permalink && (
                  <a
                    href={permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    {isNotice ? 'View Slack notice' : 'View Slack reply'}{' '}
                    <ArrowSquareOutIcon className="size-3" />
                    <span className="sr-only"> (opens in new tab)</span>
                  </a>
                )}
              </div>
              {delivery.reasonCode === 'SLACK_POST_MISSING_SCOPE' && (
                <p className="text-xs text-muted-foreground">
                  Add the chat:write scope to the Slack app, then reinstall it.
                  {isNotice &&
                    ' Reconnect the bot in Factory Factory. Reply forwarding starts after the bot posts the notice.'}
                </p>
              )}
              {mayReview && (
                <DeliveryReviewAction
                  isNotice={isNotice}
                  pending={pending}
                  onClick={() => onReview(delivery.id)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <StatusCallout tone="danger" role="alert" size="sm">
          {error}
        </StatusCallout>
      )}
    </div>
  );
}
