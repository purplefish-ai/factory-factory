import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowElbowDownLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowElbowDownLeft';
import { FolderSimpleIcon } from '@phosphor-icons/react/dist/csr/FolderSimple';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { z } from 'zod';
import { Loading } from '@/client/components/loading';
import { QueryErrorState } from '@/client/components/query-error-state';
import { STALE_TIME_MS } from '@/client/data/query-options';
import { useProjectWorkspaceQueries } from '@/client/data/use-project-workspace-query';
import {
  useNavigationActions,
  useNavigationProjects,
  useNavigationWorkspaces,
} from '@/client/features/navigation';
import { highlightSearchText } from '@/client/features/search';
import { useShortcut } from '@/client/features/shortcuts';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import { formatShortcut } from '@/client/lib/keyboard-shortcuts';
import { getProjectSectionPath } from '@/client/lib/project-navigation';
import { workspaceAction } from '@/client/lib/workspace-attention';
import { getWorkspacePath, WORKSPACE_SWITCH_STATE } from '@/client/lib/workspace-navigation';
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { ServerWorkspace } from './sidebar-workspace';
import { WorkspaceStatus } from './workspace-item-content';
import {
  getSwitcherSections,
  recordRecentWorkspace,
  type SwitcherItem,
  type SwitcherProjectWorkspaces,
} from './workspace-switcher-items';

const RECENT_KEY = 'ff:recent-workspaces';
const RecentWorkspacesSchema = z.array(z.string());
const noRecent: readonly string[] = [];

/** Remembers the order workspaces were opened in across projects, most recent first. */
function useRecentWorkspaces(currentWorkspaceId: string | undefined) {
  const [recentIds, setRecentIds] = usePersistedState<readonly string[]>(
    RECENT_KEY,
    RecentWorkspacesSchema,
    noRecent
  );
  useEffect(() => {
    if (currentWorkspaceId) {
      setRecentIds((previous) => recordRecentWorkspace(previous, currentWorkspaceId));
    }
  }, [currentWorkspaceId, setRecentIds]);
  return recentIds;
}

function MatchedText({ text, query }: { text: string; query: string }) {
  return highlightSearchText(text, query).map((part) =>
    part.matched ? (
      <mark key={part.start} className="bg-transparent font-semibold text-foreground">
        {part.text}
      </mark>
    ) : (
      <span key={part.start}>{part.text}</span>
    )
  );
}

/** True without a branch, or when it only restates the name, as `fix-login` does for "Fix login". */
function branchAddsNothing(branch: string | null, name: string): boolean {
  const words = (text: string) =>
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .join(' ');
  return branch === null || words(branch) === words(name);
}

/**
 * Every project with its workspaces: the selected one's live list, and the
 * others' lists, fetched while the switcher is open.
 */
function useSwitcherProjects(open: boolean): SwitcherProjectWorkspaces[] | undefined {
  const { projects, selectedProjectId } = useNavigationProjects();
  const { serverWorkspaces, serverWorkspacesError } = useNavigationWorkspaces();
  const otherIds = useMemo(
    () =>
      (projects ?? []).filter((project) => project.id !== selectedProjectId).map(({ id }) => id),
    [projects, selectedProjectId]
  );
  const others = useProjectWorkspaceQueries(otherIds, {
    enabled: open,
    staleTime: STALE_TIME_MS.workspaceContext,
  });
  if (!projects) {
    return undefined;
  }
  return projects.map((project) => {
    if (project.id === selectedProjectId) {
      return {
        project,
        workspaces: serverWorkspaces,
        ...(serverWorkspacesError ? { error: serverWorkspacesError } : {}),
      };
    }
    const result = others[otherIds.indexOf(project.id)];
    return {
      project,
      workspaces: result?.data?.workspaces,
      ...(result?.isError
        ? {
            error: {
              message: result.error.message,
              retry: () => {
                void result.refetch();
              },
            },
          }
        : {}),
    };
  });
}

function WorkspaceRow({
  item,
  query,
  showProject,
  onSelect,
}: {
  item: Extract<SwitcherItem, { kind: 'workspace' }>;
  query: string;
  showProject: boolean;
  onSelect: (item: SwitcherItem) => void;
}) {
  const { workspace, project } = item;
  const detail =
    workspaceAction(workspace).text ??
    workspace.conversationSummary?.sidebarSummary ??
    (branchAddsNothing(workspace.branchName, workspace.name) ? null : workspace.branchName);
  const prNumber = workspace.selectedPr?.number ?? workspace.prNumber;
  return (
    <CommandItem
      value={item.key}
      onSelect={() => onSelect(item)}
      className="group min-h-11 cursor-pointer gap-3 rounded-lg px-3 py-2"
    >
      <WorkspaceStatus workspace={workspace} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">
          <MatchedText text={workspace.name} query={query} />
        </span>
        {detail && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            <MatchedText text={detail} query={query} />
          </span>
        )}
      </span>
      {showProject && (
        <span className="max-w-32 shrink-0 truncate text-2xs text-muted-foreground">
          <MatchedText text={project.name} query={query} />
        </span>
      )}
      {prNumber && <span className="shrink-0 text-2xs text-muted-foreground">#{prNumber}</span>}
      <ArrowElbowDownLeftIcon className="hidden size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]:sm:block" />
    </CommandItem>
  );
}

/**
 * "2 need attention · 3 working", "Nothing active", or "Open board" while the
 * project's workspaces aren't loaded, so an unknown count never reads as none.
 */
function projectSummary(workspaces: readonly ServerWorkspace[] | undefined): string {
  if (!workspaces) {
    return 'Open board';
  }
  const waiting = workspaces.filter((workspace) => workspace.kanbanColumn === 'WAITING').length;
  const working = workspaces.filter((workspace) => workspace.kanbanColumn === 'WORKING').length;
  const parts = [
    waiting ? `${waiting} need${waiting === 1 ? 's' : ''} attention` : null,
    working ? `${working} working` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing active';
}

function ProjectRow({
  item,
  query,
  showProject,
  onSelect,
}: {
  item: Extract<SwitcherItem, { kind: 'project' | 'retry' }>;
  query: string;
  showProject: boolean;
  onSelect: (item: SwitcherItem) => void;
}) {
  const retry = item.kind === 'retry';
  return (
    <CommandItem
      value={item.key}
      onSelect={() => onSelect(item)}
      className="group min-h-11 cursor-pointer gap-3 rounded-lg px-3 py-2"
    >
      {retry ? (
        <ArrowClockwiseIcon className="size-4 shrink-0 text-danger" aria-hidden="true" />
      ) : (
        <FolderSimpleIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">
          {retry ? (
            `Couldn't ${item.stale ? 'refresh' : 'load'} workspaces. Retry`
          ) : (
            <MatchedText text={item.project.name} query={query} />
          )}
        </span>
        {!retry && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {projectSummary(item.workspaces)}
          </span>
        )}
      </span>
      {showProject && (
        <span className="max-w-32 shrink-0 truncate text-2xs text-muted-foreground">
          <MatchedText text={item.project.name} query={query} />
        </span>
      )}
      <ArrowElbowDownLeftIcon className="hidden size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]:sm:block" />
    </CommandItem>
  );
}

function SwitcherList({
  sections,
  query,
  currentProjectId,
  onSelect,
}: {
  sections: ReturnType<typeof getSwitcherSections>;
  query: string;
  currentProjectId: string | undefined;
  onSelect: (item: SwitcherItem) => void;
}) {
  if (sections.length === 0) {
    return (
      <p
        role="status"
        className="flex min-h-20 items-center justify-center text-sm text-muted-foreground"
      >
        {query.trim() ? 'Nothing matches' : 'No other workspaces or projects yet'}
      </p>
    );
  }
  return sections.map((section) => (
    <CommandGroup key={section.key} heading={section.label} className="p-0">
      {section.items.map((item) =>
        item.kind === 'workspace' ? (
          <WorkspaceRow
            key={item.key}
            item={item}
            query={query}
            // Mixed lists name each row's project unless it is the current one.
            showProject={
              (section.key === 'recent' || section.key === 'matches') &&
              item.project.id !== currentProjectId
            }
            onSelect={onSelect}
          />
        ) : (
          <ProjectRow
            key={item.key}
            item={item}
            query={query}
            // Away from its project's heading, a retry row names the project.
            showProject={item.kind === 'retry' && section.key === 'matches'}
            onSelect={onSelect}
          />
        )
      )}
      {section.loading && (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          Loading workspaces…
        </p>
      )}
    </CommandGroup>
  ));
}

// Keep pointer and keyboard selection local. The ranked list arrives as children,
// so changing the active option doesn't rebuild the sections or their highlights.
function SwitcherCommand({
  open,
  keys,
  query,
  onQueryChange,
  children,
}: {
  open: boolean;
  keys: string[];
  query: string;
  onQueryChange: (query: string) => void;
  children: ReactNode;
}) {
  const [selected, setSelected] = useState('');
  // The dialog can reopen during its exit animation without unmounting.
  if (!open && selected) {
    setSelected('');
  }
  // Live status updates keep the highlighted row. A new query starts at the top.
  const value = keys.includes(selected) ? selected : (keys[0] ?? '');

  return (
    <Command
      shouldFilter={false}
      value={value}
      onValueChange={setSelected}
      loop
      // cmdk's vim bindings consume Ctrl+P and Ctrl+K, which must reach the global toggles.
      vimBindings={false}
      className="**:data-[slot=command-input-wrapper]:h-12"
    >
      <CommandInput
        value={query}
        onValueChange={(next) => {
          onQueryChange(next);
          setSelected('');
        }}
        // Also when the projects arrive after opening, replacing the loading state.
        autoFocus
        maxLength={200}
        placeholder="Switch to a workspace or project…"
        aria-label="Filter workspaces and projects"
        className="h-12 text-base sm:text-sm"
      />
      <CommandList
        aria-label="Workspaces and projects"
        className="max-h-[min(28rem,60dvh)] min-h-24 scroll-py-2 p-2"
      >
        {children}
      </CommandList>
    </Command>
  );
}

/**
 * ⌘P / Ctrl+P: jump to any workspace or project. Recently visited workspaces
 * come first, across projects, so ⌘P then Enter returns to the previous one.
 */
export function WorkspaceSwitcher() {
  const navigate = useNavigate();
  const { projectsError, selectedProjectId } = useNavigationProjects();
  const { refetchProjects } = useNavigationActions();
  const { currentWorkspaceId } = useNavigationWorkspaces();
  const recentIds = useRecentWorkspaces(currentWorkspaceId);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const switcherProjects = useSwitcherProjects(open);
  // The workspace or project just chosen; its page places focus, not the closing dialog.
  const navigatedRef = useRef(false);

  const setSwitcherOpen = (value: boolean) => {
    setOpen(value);
    setQuery('');
  };
  // Always available, so an early ⌘P shows the projects loading rather than printing.
  useShortcut('workspace.switch', () => setSwitcherOpen(!open));

  const sections =
    open && switcherProjects
      ? getSwitcherSections(switcherProjects, {
          query,
          recentIds,
          currentProjectId: selectedProjectId,
          currentWorkspaceId,
        })
      : [];
  const keys = sections.flatMap((section) => section.items.map((item) => item.key));

  const choose = (item: SwitcherItem) => {
    if (item.kind === 'retry') {
      item.retry();
      return;
    }
    navigatedRef.current = true;
    setSwitcherOpen(false);
    if (item.kind === 'workspace') {
      void navigate(getWorkspacePath(item.project.slug, item.workspace), {
        state: WORKSPACE_SWITCH_STATE,
      });
    } else {
      void navigate(getProjectSectionPath(item.project.slug, 'workspaces'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={setSwitcherOpen}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (navigatedRef.current) {
            navigatedRef.current = false;
            event.preventDefault();
          }
        }}
        className="top-[calc(var(--overlay-titlebar-bottom,0px)+1rem)] max-h-[calc(100dvh-2rem)] max-w-xl translate-y-0 gap-0 overflow-hidden rounded-xl p-0 shadow-2xl sm:top-[max(calc(var(--overlay-titlebar-bottom,0px)+1rem),min(18vh,8rem))]"
      >
        <DialogTitle className="sr-only">Switch workspace or project</DialogTitle>
        <DialogDescription className="sr-only">
          Type to filter workspaces and projects by name, branch, issue or pull request, then press
          Enter to open one.
        </DialogDescription>
        {switcherProjects === undefined ? (
          // Outside the command list, whose Enter handling would swallow the retry button's.
          projectsError ? (
            <QueryErrorState
              title="Couldn't load projects"
              error={projectsError}
              onRetry={() => {
                void refetchProjects();
              }}
            />
          ) : (
            <Loading size="compact" message="Loading projects…" className="min-h-36" />
          )
        ) : (
          <SwitcherCommand open={open} keys={keys} query={query} onQueryChange={setQuery}>
            <SwitcherList
              sections={sections}
              query={query}
              currentProjectId={selectedProjectId}
              onSelect={choose}
            />
          </SwitcherCommand>
        )}
        <div
          className="hidden items-center justify-end gap-3 border-t px-3 py-2 text-2xs text-muted-foreground sm:flex"
          aria-hidden="true"
        >
          <span>↑ ↓ navigate</span>
          <span>↵ open</span>
          <span>{formatShortcut('workspace.switch')} or esc close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
