import { EnvelopeSimpleIcon } from '@phosphor-icons/react/dist/csr/EnvelopeSimple';
import { Disclosure } from '@/client/components/disclosure';
import { WorkspaceInboxPanel } from '@/client/features/inbox';
import type { InboxNotification } from './workspace-inbox-notification';

export function InboxNotificationRenderer({
  notification,
  queued = false,
}: {
  notification: InboxNotification;
  queued?: boolean;
}) {
  // The mail inbox panel mounts, and queries, only once opened.
  return (
    <Disclosure
      lazy={notification.kind === 'mail'}
      className="py-1"
      chevron="end"
      triggerClassName="gap-2 text-xs"
      contentClassName="mt-2"
      summary={
        <>
          <EnvelopeSimpleIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">
            {notification.kind === 'mail' ? 'Workspace mail' : notification.title}
            {queued && <span> · queued for next turn</span>}
          </span>
        </>
      }
    >
      {notification.kind === 'mail' ? (
        <div className="overflow-hidden rounded-md border border-border/60">
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">
            Current inbox · notification at revision {notification.revision}
          </p>
          <div className="h-96 max-h-[60vh] min-h-0">
            <WorkspaceInboxPanel workspaceId={notification.workspaceId} />
          </div>
        </div>
      ) : (
        <p className="pl-5.5 text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {notification.body}
        </p>
      )}
    </Disclosure>
  );
}
