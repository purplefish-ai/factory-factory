import type { ReactNode } from 'react';
import { AppHeaderProvider } from '@/client/components/app-header-context';
import { ErrorBoundary } from '@/client/error-boundary';
import { AppNavigationProvider, useNavigationProjects } from '@/client/features/navigation';
import { AppHeader } from '@/client/layouts/app-shell/app-header';
import { AppShortcuts } from '@/client/layouts/app-shell/app-shortcuts';
import { AppSidebar } from '@/client/layouts/app-shell/app-sidebar';
import { useRouteSidebarState } from '@/client/layouts/app-shell/use-sidebar-default-open';
import { SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * The sidebar renders outside the page boundary. Its fallback takes the
 * sidebar's place only while the sidebar (or the mobile sheet) is open.
 */
function SidebarBoundary({ children }: { children: ReactNode }) {
  const { isMobile, open, openMobile } = useSidebar();
  const visible = isMobile ? openMobile : open;
  return (
    <ErrorBoundary
      variant="compact"
      title="Couldn't show the sidebar"
      showRetry
      className={cn('w-(--sidebar-width) max-w-[80vw] shrink-0 border-r', !visible && 'hidden')}
    >
      {children}
    </ErrorBoundary>
  );
}

/**
 * The header also renders outside the page boundary. Its fallback takes the
 * header's place, below the safe area, as one row that wraps on narrow
 * screens, and leaves the page and sidebar running.
 */
export function HeaderBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      variant="compact"
      title="Couldn't show the header"
      showRetry
      className="h-auto min-h-12 shrink-0 flex-row flex-wrap gap-x-3 gap-y-1 border-b bg-shell px-3 py-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] text-left"
    >
      {children}
    </ErrorBoundary>
  );
}

interface AppLayoutProps {
  children: ReactNode;
  className?: string;
  banners?: ReactNode;
}

/** The shell inside the navigation provider, so a workspace snapshot does not re-render it. */
function AppShell({ children, banners }: Pick<AppLayoutProps, 'children' | 'banners'>) {
  const { projects, projectsError } = useNavigationProjects();
  const isFirstRun = projects?.length === 0 && !projectsError;

  return (
    <AppHeaderProvider>
      <AppShortcuts />
      <HeaderBoundary>
        <AppHeader showSidebarToggle={!isFirstRun} />
      </HeaderBoundary>
      {banners}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {isFirstRun ? null : (
          <SidebarBoundary>
            <AppSidebar />
          </SidebarBoundary>
        )}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {children}
        </main>
      </div>
    </AppHeaderProvider>
  );
}

export function AppLayout({ children, className, banners }: AppLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useRouteSidebarState();

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
      <TooltipProvider delayDuration={0}>
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={setSidebarOpen}
          className="flex-1 flex-col min-h-0"
        >
          <AppNavigationProvider>
            <AppShell banners={banners}>{children}</AppShell>
          </AppNavigationProvider>
        </SidebarProvider>
      </TooltipProvider>
    </div>
  );
}
