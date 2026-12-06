import { type ReactNode, Suspense, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { AppearanceProvider } from '@/client/components/appearance-provider';
import { Loading } from '@/client/components/loading';
import { ThemeProvider, useTheme } from '@/client/components/theme-provider';
import { useProjects } from '@/client/data/project-queries';
import { TRPCProvider } from '@/client/data/providers';
import { ErrorBoundary } from '@/client/error-boundary';
import { DataImportResultsProvider } from '@/client/features/data-import';
import { WorkspaceNotificationManager } from '@/client/features/workspace';
import { CLIHealthBanner } from '@/client/layouts/app-shell/cli-health-banner';
import { ConnectionBanner } from '@/client/layouts/app-shell/connection-banner';
import { FactoryUpdateBanner } from '@/client/layouts/app-shell/factory-update-banner';
import { ModelCatalogWarning } from '@/client/layouts/app-shell/model-catalog-warning';
import { AppLayout } from '@/client/layouts/app-shell/resizable-layout';
import { ToolAuditBanner } from '@/client/layouts/app-shell/tool-audit-banner';
import { hasExplicitLegacyProjectOwner } from '@/client/lib/project-navigation';
import { Toaster } from '@/components/ui/sonner';
import { useVisualViewportHeight } from '@/hooks/use-visual-viewport-height';
import {
  ConnectionHealthContext,
  ConnectionHealthStore,
} from '@/hooks/websocket-connection-health';

/** Banners render outside the page boundary; a failing one must not take down the app. */
function BannerBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      variant="compact"
      title="Couldn't show a notice"
      showRetry
      className="h-auto border-b py-2"
    >
      {children}
    </ErrorBoundary>
  );
}

function RootLayout() {
  const { projects } = useProjects();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { height: viewportHeight, offsetTop: viewportOffsetTop } = useVisualViewportHeight();
  const viewportTransform =
    viewportOffsetTop === '0px' ? undefined : `translateY(${viewportOffsetTop})`;

  // Redirect to onboarding when no projects exist
  // Only redirect from top-level paths, not from specific project routes
  useEffect(() => {
    const isProjectSpecificRoute = /^\/projects\/[^/]+/.test(pathname);
    // Only a loaded empty list redirects; loading and failed lists leave projects undefined.
    if (
      projects?.length === 0 &&
      !pathname.startsWith('/projects/new') &&
      !isProjectSpecificRoute &&
      !/^\/admin\/project\/?$/i.test(pathname) &&
      !hasExplicitLegacyProjectOwner(pathname, search)
    ) {
      void navigate('/projects/new');
    }
  }, [projects, pathname, search, navigate]);

  return (
    <div
      id="app-content"
      tabIndex={-1}
      className="flex flex-col overflow-hidden"
      style={{ height: viewportHeight, transform: viewportTransform }}
    >
      <AppLayout
        className="flex-1 overflow-hidden"
        banners={
          <>
            <BannerBoundary>
              <ConnectionBanner />
            </BannerBoundary>
            <BannerBoundary>
              <FactoryUpdateBanner />
            </BannerBoundary>
            <BannerBoundary>
              <CLIHealthBanner />
            </BannerBoundary>
            <BannerBoundary>
              <ModelCatalogWarning />
            </BannerBoundary>
            <BannerBoundary>
              <ToolAuditBanner />
            </BannerBoundary>
          </>
        }
      >
        <ErrorBoundary resetKey={`${pathname}${search}`}>
          <Suspense fallback={<Loading message="Loading page…" />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </AppLayout>
    </div>
  );
}

/** Toasts follow the saved light/dark mode, including `system`. */
function ThemedToaster() {
  const { theme } = useTheme();
  return <Toaster theme={theme} />;
}

export function Root() {
  // Every WebSocket below reports here, for the connection banner.
  const [connectionHealth] = useState(() => new ConnectionHealthStore());
  return (
    <ThemeProvider>
      <TRPCProvider>
        <ConnectionHealthContext.Provider value={connectionHealth}>
          <AppearanceProvider>
            <DataImportResultsProvider
              onDismiss={() => document.getElementById('app-content')?.focus()}
            >
              <WorkspaceNotificationManager />
              <RootLayout />
              <ThemedToaster />
            </DataImportResultsProvider>
          </AppearanceProvider>
        </ConnectionHealthContext.Provider>
      </TRPCProvider>
    </ThemeProvider>
  );
}
