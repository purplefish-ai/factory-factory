import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import { Badge } from '@/components/ui/badge';

/** The surrounding navigation control supplies the accessible count labels. */
export function BoardCountBadges({
  waiting,
  working,
  waitingPending,
  showLabels,
}: {
  waiting: number;
  working: number;
  showLabels?: boolean;
  waitingPending?: string | null;
}) {
  return (
    <>
      <Badge aria-hidden="true" variant={waitingPending ? 'attention' : 'warning'} size="count">
        {waitingPending ? <PendingRequestIcon type={waitingPending} className="size-3" /> : null}
        {waiting}
      </Badge>
      {showLabels && (
        <span aria-hidden="true" className="mr-1 hidden text-xs @[19rem]/board:inline">
          Attention
        </span>
      )}
      <Badge aria-hidden="true" variant="secondary" size="count">
        {working}
      </Badge>
      {showLabels && (
        <span aria-hidden="true" className="hidden text-xs @[19rem]/board:inline">
          Working
        </span>
      )}
    </>
  );
}
