import { ListIcon } from '@phosphor-icons/react/dist/csr/List';
import { SidebarSimpleIcon } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { useAppHeaderSetters, useAppHeaderState } from '@/client/components/app-header-context';
import { IconButton } from '@/client/components/icon-button';
import { HostLoadIndicator } from '@/client/features/host-metrics';
import { GlobalSearch } from '@/client/features/search';
import { ShortcutKeys } from '@/client/features/shortcuts';
import { getAriaKeyShortcuts } from '@/client/lib/keyboard-shortcuts';
import { useSidebar } from '@/components/ui/sidebar';
import { useIsMobile } from '@/hooks/use-mobile';
import './app-header.css';

function SidebarToggleButton() {
  const { toggleSidebar } = useSidebar();
  const isMobile = useIsMobile();

  return (
    <IconButton
      label="Toggle sidebar"
      tooltip={
        <span className="flex items-center gap-2">
          Toggle sidebar
          <ShortcutKeys id="app.toggleSidebar" />
        </span>
      }
      tooltipSide="right"
      size="icon-sm"
      aria-keyshortcuts={getAriaKeyShortcuts('app.toggleSidebar')}
      onClick={toggleSidebar}
    >
      {isMobile ? <ListIcon /> : <SidebarSimpleIcon />}
    </IconButton>
  );
}

export function AppHeader({ showSidebarToggle = true }: { showSidebarToggle?: boolean }) {
  const { title } = useAppHeaderState();
  const { setRightSlot, setRightEndSlot, setLeftStartSlot, setLeftExtraSlot } =
    useAppHeaderSetters();

  return (
    <header className="app-header flex shrink-0 items-stretch border-b bg-shell px-2 min-h-12 pt-[env(safe-area-inset-top)]">
      <div className="app-header-controls @container/header flex min-w-0 flex-1 items-center gap-1 md:gap-x-2">
        {showSidebarToggle ? <SidebarToggleButton /> : null}
        <div
          data-slot="header-navigation"
          className="flex min-w-0 flex-1 items-center gap-1 md:gap-2"
        >
          <div
            data-slot="header-context"
            className="flex min-w-0 flex-1 items-center gap-1 md:gap-2"
          >
            <div ref={setLeftStartSlot} className="flex min-w-0 flex-1 items-center empty:hidden" />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold empty:hidden">
              {title}
            </span>
          </div>
          <div
            ref={setLeftExtraSlot}
            data-slot="header-status"
            className="flex shrink-0 items-center gap-1 empty:hidden"
          />
        </div>
        <div
          data-slot="header-actions"
          ref={setRightSlot}
          className="ml-auto flex shrink-0 items-center gap-1 empty:hidden"
        />
        <div data-slot="header-host-load" className="flex shrink-0 items-center empty:hidden">
          <HostLoadIndicator />
        </div>
        <div data-slot="header-search" className="flex shrink-0 items-center empty:hidden">
          <GlobalSearch />
        </div>
        <div
          data-slot="header-end"
          ref={setRightEndSlot}
          className="flex shrink-0 items-center empty:hidden"
        />
      </div>
    </header>
  );
}
