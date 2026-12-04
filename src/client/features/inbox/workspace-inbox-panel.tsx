import { EnvelopeSimpleIcon } from '@phosphor-icons/react/dist/csr/EnvelopeSimple';
import { useState } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { PanelHeader } from '@/client/components/panel-header';
import { QueryState } from '@/client/components/query-state';
import { StatusCallout } from '@/client/components/status-callout';
import { StatusChip } from '@/client/components/status-indicators';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { WorkspaceMailSummary } from '@/shared/workspace-mail';
import { WorkspaceMailDetail } from './workspace-mail-detail';
import { MailMetadata } from './workspace-mail-metadata';

function isUnread(mail: WorkspaceMailSummary) {
  return !(mail.readAt || mail.acknowledgedAt || mail.supersededAt);
}

export function WorkspaceInboxPanel({ workspaceId }: { workspaceId: string }) {
  // A workspace change discards selection and any in-flight body view.
  return <WorkspaceInbox key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceInbox({ workspaceId }: { workspaceId: string }) {
  const utils = trpc.useUtils();
  const retryWake = trpc.workspace.retryMailWake.useMutation({
    // Failures render inline below the retry button.
    meta: { errorToast: false },
    onSuccess: () => {
      void utils.workspace.listMail.invalidate({ workspaceId });
    },
  });
  const [selected, setSelected] = useState<WorkspaceMailSummary | null>(null);
  const mail = trpc.workspace.listMail.useInfiniteQuery(
    { workspaceId, limit: 20 },
    {
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      refetchInterval: POLL_INTERVAL_MS.workspaceContext,
    }
  );
  const items = [
    ...new Map(
      mail.data?.pages.flatMap((page) => page.items).map((item) => [item.id, item])
    ).values(),
  ];
  // Retry repeats the failed action: an older page, or the list itself.
  const mailQuery = {
    data: mail.data,
    error: mail.error,
    isFetching: mail.isFetching,
    refetch: () => (mail.isFetchNextPageError ? mail.fetchNextPage() : mail.refetch()),
  };

  if (selected) {
    return (
      <WorkspaceMailDetail
        workspaceId={workspaceId}
        mail={selected}
        onBack={() => setSelected(null)}
      />
    );
  }
  return (
    <section aria-label="Workspace inbox" className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {mail.data?.pages.at(-1)?.wakeAmbiguous && (
          <PanelHeader className="text-xs">
            <p>Delivery could not be confirmed. Retrying may notify the agent again.</p>
            <Button
              variant="outline"
              size="sm"
              pending={retryWake.isPending}
              pendingLabel="Retrying notification…"
              onClick={() => retryWake.mutate({ workspaceId })}
            >
              Retry mail notification
            </Button>
            {retryWake.isError && (
              <StatusCallout tone="danger" role="alert" size="sm">
                Couldn't retry mail notification. {retryWake.error.message}
              </StatusCallout>
            )}
          </PanelHeader>
        )}
        <QueryState
          query={mailQuery}
          errorTitle="Couldn't load inbox"
          loadingMessage="Loading inbox…"
          size="compact"
          isEmpty={() => items.length === 0}
          empty={<EmptyState size="compact" icon={EnvelopeSimpleIcon} title="No messages yet" />}
        >
          {() => (
            <>
              <ul className="divide-y divide-border/50">
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="w-full space-y-1.5 px-3 py-3 text-left transition-colors hover:bg-muted/50 focus-ring focus-visible:ring-inset"
                      onClick={() => setSelected(item)}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span
                          className={cn('break-words text-sm', isUnread(item) && 'font-semibold')}
                        >
                          {item.subject || 'Workspace message'}
                        </span>
                        {isUnread(item) && <StatusChip tone="info">Unread</StatusChip>}
                      </span>
                      <MailMetadata mail={item} />
                      <span className="line-clamp-2 break-words text-xs text-muted-foreground">
                        {item.preview}
                      </span>
                      {item.acknowledgedAt && (
                        <span className="block text-xs text-muted-foreground">Acknowledged</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {mail.hasNextPage && (
                <div className="p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={mail.isFetching}
                    pending={mail.isFetchingNextPage}
                    pendingLabel="Loading messages…"
                    onClick={() => void mail.fetchNextPage()}
                  >
                    Load older messages
                  </Button>
                </div>
              )}
            </>
          )}
        </QueryState>
      </div>
    </section>
  );
}
