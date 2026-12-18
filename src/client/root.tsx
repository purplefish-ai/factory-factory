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
import { hasNoCodeProjects } from '@/client/lib/project-kind';
import { hasExplicitLegacyProjectOwner } from '@/client/lib/project-navigation';
import { Toaster } from '@/components/ui/sonner';
import { useVisualViewportHeight } from '@/hooks/use-visual-viewport-height';
import {
  ConnectionHealthContext,
  ConnectionHealthStore,
} from '@/hooks/websocket-connection-health';

const APP_CONTENT_ID = 'app-content';

/**
 * Moves focus to the app content, for a dialog whose trigger is gone. The
 * content is focusable only until focus leaves it or the next press inside it:
 * a focusable ancestor would take focus from every click on a page's
 * background, and Page Down, Home and End would then scroll nothing, since the
 * content itself does not scroll.
 */
function focusAppContent() {
  const content = document.getElementById(APP_CONTENT_ID);
  if (!content) {
    return;
  }
  const listeners = new AbortController();
  const release = () => {
    listeners.abort();
    content.removeAttribute('tabindex');
  };
  content.tabIndex = -1;
  content.addEventListener('blur', release, { signal: listeners.signal });
  // A press on the page background would otherwise keep focus here, with no blur.
  content.addEventListener('pointerdown', release, { signal: listeners.signal });
  content.focus();
}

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
      hasNoCodeProjects(projects) &&
      // With only the built-in Chief of Staff, the Projects page stays reachable.
      !((projects?.length ?? 0) > 0 && /^\/projects\/?$/.test(pathname)) &&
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
      id={APP_CONTENT_ID}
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
            <DataImportResultsProvider onDismiss={focusAppContent}>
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
