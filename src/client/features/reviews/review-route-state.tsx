import { PageShell } from '@/client/components/page-shell';
import { QueryErrorState } from '@/client/components/query-error-state';
import { StatusCallout } from '@/client/components/status-callout';

/** The Reviews page when it has no list to show: a missing project or a failed load. */
export function ReviewRouteState({
  message,
  error,
  title = "Couldn't load reviews",
  onRetry,
  isRetrying = false,
  hideTitle = false,
}: {
  message?: string;
  error?: string;
  /** What failed, shown above `error` when the page can retry. */
  title?: string;
  onRetry?: () => void;
  /** True while a retry is in flight. */
  isRetrying?: boolean;
  /** The project header is mounted and its breadcrumb already names the page. */
  hideTitle?: boolean;
}) {
  return (
    <PageShell variant="tool" title="Reviews" hideTitle={hideTitle}>
      {error && onRetry ? (
        <QueryErrorState
          title={title}
          error={{ message: error }}
          onRetry={onRetry}
          isRetrying={isRetrying}
          className="min-h-0 flex-1"
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          {error ? (
            // A link that can never resolve, such as an invalid repository: nothing to retry.
            <StatusCallout role="alert" tone="danger" className="w-full max-w-md">
              {error}
            </StatusCallout>
          ) : (
            <p role="status" className="text-center text-sm text-muted-foreground">
              {message}
            </p>
          )}
        </div>
      )}
    </PageShell>
  );
}
