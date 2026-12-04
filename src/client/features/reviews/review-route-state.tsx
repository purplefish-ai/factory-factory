import { PageShell } from '@/client/components/page-shell';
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
        <div className="space-y-3 text-center" role={error ? 'alert' : 'status'}>
          <p className="text-sm text-muted-foreground">{error ?? message}</p>
          {error && onRetry ? <Button onClick={onRetry}>Retry</Button> : null}
        </div>
      </div>
    </PageShell>
  );
}
