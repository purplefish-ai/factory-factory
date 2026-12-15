import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import { Badge } from '@/components/ui/badge';

/** The surrounding navigation control supplies the accessible count labels. */
export function BoardCountBadges({
  waiting,
  working,
  waitingPending,
}: {
  waiting: number;
  working: number;
  waitingPending?: string | null;
}) {
  return (
    <>
      <Badge aria-hidden="true" variant={waitingPending ? 'attention' : 'warning'} size="count">
        {waitingPending ? <PendingRequestIcon type={waitingPending} className="size-3" /> : null}
        {waiting}
      </Badge>
      <Badge aria-hidden="true" variant="secondary" size="count">
        {working}
      </Badge>
    </>
  );
}
