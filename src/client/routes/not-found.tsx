import { Link, useLocation } from 'react-router';
import { PageShell } from '@/client/components/page-shell';
import { Button } from '@/components/ui/button';

/** Unmatched URLs render inside the app shell, so the sidebar stays available. */
export default function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <PageShell
      title="Page not found"
      description={
        <>
          Nothing lives at <code className="break-all font-mono">{pathname}</code>.
        </>
      }
    >
      <Button asChild variant="outline">
        <Link to="/">Go to home</Link>
      </Button>
    </PageShell>
  );
}
