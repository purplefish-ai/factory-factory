import { PageShell } from '@/client/components/page-shell';
import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';

/** The Reviews page when it has no list to show: a missing project or a failed load. */
export function ReviewRouteState({
  message,
  error,
  onRetry,
  hideTitle = false,
}: {
  message?: string;
  error?: string;
  onRetry?: () => void;
  /** The project header is mounted and its breadcrumb already names the page. */
  hideTitle?: boolean;
}) {
  return (
    <PageShell variant="tool" title="Reviews" hideTitle={hideTitle}>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {error ? (
          <StatusCallout
            role="alert"
            tone="danger"
            className="w-full max-w-md"
            action={
              onRetry ? (
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Retry
                </Button>
              ) : undefined
            }
          >
            {error}
          </StatusCallout>
        ) : (
          <p role="status" className="text-center text-sm text-muted-foreground">
            {message}
          </p>
        )}
      </div>
    </PageShell>
  );
}
