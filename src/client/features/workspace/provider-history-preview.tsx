import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { useEffect, useRef } from 'react';
import { QueryState, type QueryStateQuery } from '@/client/components/query-state';
import { StatusCallout } from '@/client/components/status-callout';
import { QUERY_RETRY } from '@/client/data/query-options';
import { type AppRouter, trpc } from '@/client/data/trpc';
import { GroupedMessageItemRenderer, projectAcpTranscriptUpdates } from '@/client/features/chat';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';

type PreviewSelection = inferRouterInputs<AppRouter>['session']['previewProviderHistorySession'];
type PreviewResult = inferRouterOutputs<AppRouter>['session']['previewProviderHistorySession'];

export function ProviderHistoryPreviewBody({ query }: { query: QueryStateQuery<PreviewResult> }) {
  return (
    <QueryState
      // A failed scope check can leave previously read text in the query cache.
      query={query.error ? { ...query, data: undefined } : query}
      errorTitle="Couldn't preview conversation"
      loadingMessage="Loading conversation preview…"
      size="compact"
    >
      {(data) => {
        if (data.outcome === 'unsupported') {
          return (
            <p className="text-sm text-muted-foreground">
              This provider adapter doesn't support previews. You can still open the conversation.
            </p>
          );
        }
        const messages = projectAcpTranscriptUpdates(data.updates);
        if (messages.length === 0) {
          return <p className="text-sm text-muted-foreground">No text messages to preview.</p>;
        }
        return (
          <>
            {data.truncated && (
              <p className="text-sm text-muted-foreground">
                Showing a portion of the recent messages.
              </p>
            )}
            <ScrollArea
              className="min-w-0 rounded-md border"
              viewportProps={{
                role: 'region',
                'aria-label': 'Conversation messages',
                tabIndex: 0,
                className: 'max-h-[min(45vh,25rem)]',
              }}
            >
              <div className="space-y-3 p-3">
                {messages.map((message) => (
                  <GroupedMessageItemRenderer key={message.id} item={message} />
                ))}
              </div>
            </ScrollArea>
          </>
        );
      }}
    </QueryState>
  );
}

export function ProviderHistoryPreview({
  selection,
  title,
  opening,
  openError,
  onOpen,
  onBack,
}: {
  selection: PreviewSelection;
  title: string;
  opening: boolean;
  openError?: string;
  onOpen: () => void;
  onBack: () => void;
}) {
  const query = trpc.session.previewProviderHistorySession.useQuery(selection, {
    gcTime: 0,
    retry: QUERY_RETRY.costlyRead,
    refetchOnReconnect: false,
  });
  const backButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => backButtonRef.current?.focus(), []);
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words pr-6">{title}</DialogTitle>
        <DialogDescription>Preview saved messages from this conversation.</DialogDescription>
      </DialogHeader>
      <ProviderHistoryPreviewBody query={query} />
      {openError && (
        <StatusCallout tone="danger" role="alert">
          {openError}
        </StatusCallout>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button ref={backButtonRef} variant="outline" disabled={opening} onClick={onBack}>
          Back to conversations
        </Button>
        <Button pending={opening} pendingLabel="Opening conversation" onClick={onOpen}>
          Open conversation
        </Button>
      </div>
    </>
  );
}
