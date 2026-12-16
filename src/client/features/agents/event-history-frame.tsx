import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import type { ReactNode } from 'react';
import { Disclosure } from '@/client/components/disclosure';
import { EmptyState } from '@/client/components/empty-state';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import { Timestamp } from '@/client/components/timestamp';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { EventSummary } from '@/shared/automation-event-history';
import { DescriptionList } from './description-list';
import { describeEventReason } from './event-history-reasons';

/** The parts of a paged history query the frame reads. */
export interface EventHistoryQuery {
  error: { message: string } | null;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  hasNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
  refetch: () => Promise<unknown>;
}

/**
 * Loading, error, empty and "Load more" states shared by the Runs and Events
 * views. Rows stay listed under a failed refresh or a failed next page.
 */
export function EventHistoryFrame({
  title,
  noun,
  emptyDescription,
  query,
  count,
  children,
}: {
  title: string;
  /** Plural, lower case: "runs" or "events". */
  noun: string;
  emptyDescription: string;
  query: EventHistoryQuery;
  /** Rows loaded so far; undefined until the first page arrives. */
  count: number | undefined;
  children: ReactNode;
}) {
  const { error } = query;
  const retry = () => {
    void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch());
  };
  return (
    <section aria-label={title} className="min-w-0 space-y-4">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-1 text-xs text-muted-foreground">Newest first</p>
      </div>
      {error && count === undefined ? (
        <QueryErrorState
          title={`Couldn't load ${noun}`}
          error={error}
          onRetry={retry}
          isRetrying={query.isFetching}
          className="p-0"
        />
      ) : null}
      {error && count !== undefined ? (
        <QueryRefreshError
          title={
            query.isFetchNextPageError ? `Couldn't load more ${noun}` : `Couldn't refresh ${noun}`
          }
          error={error}
          onRetry={retry}
          isRetrying={query.isFetching}
          className="rounded-lg border"
        />
      ) : null}
      {/* Unresolved, including a paused offline read, until rows or an error arrive. */}
      {count === undefined && !error && (
        <div role="status" className="space-y-2">
          <span className="sr-only">Loading {noun}…</span>
          <Skeleton className="h-24 rounded-lg" />
          <Skeleton className="h-24 rounded-lg" />
        </div>
      )}
      {/* A loaded empty page stays visible under a failed refresh notice. */}
      {count === 0 && query.hasNextPage && (
        <p className="text-sm text-muted-foreground">
          No matches so far. Load more to search older activity.
        </p>
      )}
      {count === 0 && !query.hasNextPage && (
        <EmptyState
          title={`No ${noun} yet`}
          description={emptyDescription}
          className="rounded-lg border border-dashed"
        />
      )}
      {count !== undefined && count > 0 && children}
      {query.hasNextPage && !query.isFetchNextPageError && (
        <Button
          variant="outline"
          size="sm"
          pending={query.isFetchingNextPage}
          pendingLabel={`Loading more ${noun}…`}
          onClick={() => void query.fetchNextPage()}
        >
          Load more {noun}
        </Button>
      )}
    </section>
  );
}

/** A stored reason as a readable phrase, with the code kept in its title for support. */
export function EventReason({ code, fallback }: { code: string | null; fallback?: string }) {
  const phrase = describeEventReason(code) ?? fallback;
  if (!phrase) {
    return null;
  }
  return (
    <p className="break-words" title={code ?? undefined}>
      {phrase}
    </p>
  );
}

/** A timestamp with its full precision on hover. */
export function EventTime({ value, prefix }: { value: string; prefix: string }) {
  return (
    <span className="text-muted-foreground">
      {prefix} <Timestamp value={value} format="datetime" />
    </span>
  );
}

/** Support details: identifiers and raw codes, collapsed by default. */
export function EventHistoryDetails({
  rows,
}: {
  rows: ReadonlyArray<readonly [label: string, value: ReactNode]>;
}) {
  return (
    <Disclosure summary="Details" className="text-muted-foreground" contentClassName="mt-2">
      <DescriptionList rows={rows} valueClassName="break-all" />
    </Disclosure>
  );
}

export function EventSourceLink({ event }: { event: EventSummary }) {
  return (
    event.sourceUrl && (
      <a
        href={event.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
      >
        {event.provider === 'SLACK' ? 'View Slack message' : 'View GitHub issue'}{' '}
        <ArrowSquareOutIcon className="size-3" aria-hidden="true" />
        <span className="sr-only"> (opens in new tab)</span>
      </a>
    )
  );
}
