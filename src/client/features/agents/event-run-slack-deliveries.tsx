import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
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

function labelFor(delivery: Delivery): string {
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
          const permalink =
            delivery.lane === 'THREAD' && delivery.status === 'SENT'
              ? slackPermalink(delivery.permalink)
              : null;
          const mayReview =
            delivery.lane === 'THREAD' && delivery.status === 'UNCERTAIN' && onReview;
          return (
            <li key={delivery.id} className="space-y-1.5 rounded-md border p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span>{labelFor(delivery)}</span>
                <Badge
                  variant={
                    delivery.status === 'FAILED'
                      ? 'destructive'
                      : delivery.status === 'UNCERTAIN'
                        ? 'warning'
                        : 'outline'
                  }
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
                    View Slack reply <ArrowSquareOutIcon className="size-3" />
                    <span className="sr-only"> (opens in new tab)</span>
                  </a>
                )}
              </div>
              {delivery.reasonCode === 'SLACK_POST_MISSING_SCOPE' && (
                <p className="text-xs text-muted-foreground">
                  Add the chat:write scope to the Slack app, then reinstall it.
                </p>
              )}
              {mayReview && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    Check the Slack thread first.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onReview(delivery.id)}
                  >
                    Mark reviewed
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
