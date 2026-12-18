import { BriefcaseIcon } from '@phosphor-icons/react/dist/csr/Briefcase';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretUpDownIcon } from '@phosphor-icons/react/dist/csr/CaretUpDown';
import { Fragment, type MouseEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { BoardCountBadges } from '@/client/components/board-count-badges';
import { IconButton } from '@/client/components/icon-button';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import { getProjectSectionPath, getProjectSwitchPath } from '@/client/lib/project-navigation';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';

const DEFAULT_PROJECT_BUTTON_CLASS =
  'h-7 w-auto max-w-[18rem] border-0 bg-transparent px-0.5 text-sm font-semibold text-foreground shadow-none sm:px-1';

type BoardCounts = { working: number; waiting: number };

function boardCountsLabel(counts: BoardCounts) {
  return `Needs attention ${counts.waiting} Working ${counts.working}`;
}

function getProjectInitials(name: string): string {
  const tokens = name
    .trim()
    .split(/[\s\-_/.]+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return name;
  }

  if (tokens.length === 1) {
    return tokens[0]?.slice(0, 2).toUpperCase() ?? name;
  }

  return tokens
    .slice(0, 3)
    .map((token) => token[0]?.toUpperCase() ?? '')
    .join('');
}

export function ProjectSelectorDropdown({
  selectedProjectSlug,
  onProjectChange,
  projects,
  triggerClassName,
  projectButtonClassName,
  triggerId = 'project-select',
  onCurrentProjectSelect,
  onRetryProjects,
  onMenuOpen,
  showLeadingSlash = false,
  showTrailingSlash = false,
  trailingSeparatorType = 'chevron',
  selectedBoardCounts,
}: {
  selectedProjectSlug: string;
  onProjectChange: (value: string) => void;
  projects:
    | Array<{
        id: string;
        slug: string;
        name: string;
        kind?: string;
        boardCounts?: BoardCounts;
      }>
    | undefined;
  triggerClassName?: string;
  projectButtonClassName?: string;
  triggerId?: string;
  onCurrentProjectSelect?: () => void;
  onRetryProjects?: () => void;
  onMenuOpen?: () => void;
  showLeadingSlash?: boolean;
  showTrailingSlash?: boolean;
  trailingSeparatorType?: 'chevron' | 'slash';
  /** Queue counts shown beside the selected project's name on wide desktop headers. */
  selectedBoardCounts?: BoardCounts;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const selectedProject = projects?.find((project) => project.slug === selectedProjectSlug);
  const selectedProjectId = selectedProject?.id;
  const selectedProjectName = selectedProject?.name ?? 'Select a project';
  const nameRef = useRef<HTMLSpanElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const name = nameRef.current;
    if (!(name && isMobile && selectedProjectId && selectedProjectName)) {
      setCompact(false);
      return;
    }
    const measure = () => setCompact(name.scrollWidth > name.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(name);
    return () => observer.disconnect();
  }, [isMobile, selectedProjectId, selectedProjectName]);
  // On desktop the name links to the board and only the caret opens the menu;
  // phones keep the whole name as the menu trigger.
  const openBoard = isMobile || !selectedProject ? undefined : onCurrentProjectSelect;
  const nameLinkRef = useRef<HTMLAnchorElement>(null);
  const [menuAlignOffset, setMenuAlignOffset] = useState(0);
  const { pathname, search } = useLocation();
  const countsDescriptionId = useId();

  // Keep browser link behavior for new tabs/windows and middle clicks. Only
  // ordinary activation changes this tab's persisted project selection.
  const activateLink = (event: MouseEvent<HTMLAnchorElement>, action: () => void) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    setOpen(false);
    action();
  };

  return (
    <div className="flex min-w-0 items-center gap-0.5">
      {showLeadingSlash ? (
        <span className="hidden shrink-0 text-muted-foreground md:inline-flex" aria-hidden>
          <CaretRightIcon className="size-3.5" />
        </span>
      ) : null}
      <DropdownMenu
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) {
            // Start the menu under the name link rather than the caret.
            setMenuAlignOffset(-(nameLinkRef.current?.offsetWidth ?? 0));
            onMenuOpen?.();
          }
        }}
      >
        {openBoard ? (
          // The name truncates first; the caret gives way only once the name is
          // gone, as in a crowded installed-app title bar.
          <div className="flex min-w-0 max-w-[18rem] items-center">
            <Link
              ref={nameLinkRef}
              to={getProjectSectionPath(selectedProjectSlug, 'workspaces')}
              title={selectedProjectName}
              aria-describedby={selectedBoardCounts ? countsDescriptionId : undefined}
              onClick={(event) => activateLink(event, openBoard)}
              className={cn(
                'flex h-7 min-w-0 shrink-[9999] items-center pl-1 text-sm font-semibold text-foreground hover:underline focus-ring',
                projectButtonClassName
              )}
            >
              <span className="truncate">{selectedProjectName}</span>
            </Link>
            {selectedBoardCounts ? (
              <>
                <span
                  data-testid="project-board-counts"
                  className="ml-1 hidden shrink-0 gap-1 @[72rem]/header:flex"
                >
                  <BoardCountBadges {...selectedBoardCounts} />
                </span>
                <span id={countsDescriptionId} className="sr-only">
                  {boardCountsLabel(selectedBoardCounts)}
                </span>
              </>
            ) : null}
            <DropdownMenuTrigger asChild>
              <IconButton
                id={triggerId}
                label={`Open project menu: ${selectedProjectName}`}
                size="icon-xs"
                className={cn('min-w-0 shrink text-foreground', triggerClassName)}
              >
                <CaretUpDownIcon aria-hidden className="size-3.5 opacity-70" />
              </IconButton>
            </DropdownMenuTrigger>
          </div>
        ) : (
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              id={triggerId}
              aria-label={`Open project menu: ${selectedProjectName}`}
              title={selectedProjectName}
              className={cn(
                'flex min-w-0 items-center gap-1 hover:text-foreground focus-ring',
                DEFAULT_PROJECT_BUTTON_CLASS,
                projectButtonClassName,
                triggerClassName
              )}
            >
              <span className="relative grid min-w-[3em] text-left">
                <span
                  ref={nameRef}
                  className={cn('col-start-1 row-start-1 truncate', compact && 'invisible')}
                >
                  {selectedProjectName}
                </span>
                {compact ? (
                  <span className="absolute inset-0 truncate">
                    {getProjectInitials(selectedProjectName)}
                  </span>
                ) : null}
              </span>
              <CaretUpDownIcon aria-hidden className="size-3 shrink-0 opacity-70 md:size-3.5" />
            </button>
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent align="start" alignOffset={menuAlignOffset}>
          {projects?.map((project, index) => {
            const isChiefOfStaff = isChiefOfStaffKind(project.kind);
            const pinnedGroupEnds =
              isChiefOfStaff &&
              projects[index + 1] &&
              !isChiefOfStaffKind(projects[index + 1]?.kind);
            const isCurrent = project.slug === selectedProjectSlug;
            const openCurrent = isCurrent && onCurrentProjectSelect;
            return (
              <Fragment key={project.id}>
                <DropdownMenuItem asChild>
                  <Link
                    to={
                      openCurrent
                        ? getProjectSectionPath(project.slug, 'workspaces')
                        : getProjectSwitchPath(project.slug, pathname, search)
                    }
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={(event) =>
                      activateLink(event, () => {
                        if (openCurrent) {
                          onCurrentProjectSelect();
                        } else {
                          onProjectChange(project.slug);
                        }
                      })
                    }
                    className="flex items-center gap-4"
                  >
                    {isChiefOfStaff ? (
                      <BriefcaseIcon aria-hidden className="-mr-2 size-4 shrink-0" />
                    ) : null}
                    <span data-project-name className="min-w-0 flex-1 break-words">
                      {project.name}
                    </span>
                    {project.boardCounts ? (
                      <span
                        role="img"
                        className="flex shrink-0 gap-1"
                        aria-label={boardCountsLabel(project.boardCounts)}
                      >
                        <span className="sr-only">{boardCountsLabel(project.boardCounts)}</span>
                        <BoardCountBadges {...project.boardCounts} />
                      </span>
                    ) : null}
                  </Link>
                </DropdownMenuItem>
                {pinnedGroupEnds ? <DropdownMenuSeparator /> : null}
              </Fragment>
            );
          })}
          {onRetryProjects ? (
            <DropdownMenuItem onSelect={onRetryProjects} className="text-destructive">
              Retry projects
            </DropdownMenuItem>
          ) : null}
          {projects?.length || onRetryProjects ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem asChild>
            <Link
              to="/projects/new"
              onClick={(event) => activateLink(event, () => onProjectChange('__create__'))}
            >
              + Create project
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link
              to="/projects"
              onClick={(event) => activateLink(event, () => onProjectChange('__manage__'))}
            >
              Manage projects…
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {showTrailingSlash ? (
        <span className="-ml-0.5 shrink-0 text-muted-foreground" aria-hidden>
          {trailingSeparatorType === 'slash' ? (
            <span className="text-xs">/</span>
          ) : (
            <CaretRightIcon className="size-3.5" />
          )}
        </span>
      ) : null}
    </div>
  );
}
