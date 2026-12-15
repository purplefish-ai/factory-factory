import { ArrowElbowDownLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowElbowDownLeft';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { z } from 'zod';
import { Loading } from '@/client/components/loading';
import { QueryErrorState } from '@/client/components/query-error-state';
import { useNavigationProjects, useNavigationWorkspaces } from '@/client/features/navigation';
import { highlightSearchText } from '@/client/features/search';
import { useShortcut } from '@/client/features/shortcuts';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import { formatShortcut } from '@/client/lib/keyboard-shortcuts';
import { workspaceAction } from '@/client/lib/workspace-attention';
import { getWorkspacePath } from '@/client/lib/workspace-navigation';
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
import { getWorkspaceSwitcherSections, recordRecentWorkspace } from './workspace-switcher-items';

const RECENT_KEY_PREFIX = 'ff:recent-workspaces:';
const RecentWorkspacesSchema = z.array(z.string());
const noRecent: readonly string[] = [];

/** Remembers the order this project's workspaces were opened in, most recent first. */
function useRecentWorkspaces(projectId: string | undefined, currentWorkspaceId?: string) {
  const [recentIds, setRecentIds] = usePersistedState<readonly string[]>(
    projectId ? `${RECENT_KEY_PREFIX}${projectId}` : null,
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

function SwitcherRow({
  workspace,
  query,
  onSelect,
}: {
  workspace: ServerWorkspace;
  query: string;
  onSelect: (workspace: ServerWorkspace) => void;
}) {
  const detail =
    workspaceAction(workspace).text ??
    workspace.conversationSummary?.sidebarSummary ??
    (branchAddsNothing(workspace.branchName, workspace.name) ? null : workspace.branchName);
  const prNumber = workspace.selectedPr?.number ?? workspace.prNumber;
  return (
    <CommandItem
      value={workspace.id}
      onSelect={() => onSelect(workspace)}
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
      {prNumber && <span className="shrink-0 text-2xs text-muted-foreground">#{prNumber}</span>}
      <ArrowElbowDownLeftIcon className="hidden size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]:sm:block" />
    </CommandItem>
  );
}

/**
 * ⌘P / Ctrl+P: jump to another workspace in the selected project. Recently
 * visited workspaces come first, so ⌘P then Enter returns to the previous one.
 */
export function WorkspaceSwitcher() {
  const navigate = useNavigate();
  const { selectedProjectId, selectedProjectSlug } = useNavigationProjects();
  const { serverWorkspaces, serverWorkspacesError, currentWorkspaceId } = useNavigationWorkspaces();
  const slug = selectedProjectId ? selectedProjectSlug : '';
  const recentIds = useRecentWorkspaces(selectedProjectId, currentWorkspaceId);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  // The workspace just chosen; its page places focus, not the closing dialog.
  const navigatedRef = useRef(false);

  const setSwitcherOpen = (value: boolean) => {
    setOpen(value);
    setQuery('');
    setSelected('');
  };
  useShortcut('workspace.switch', () => setSwitcherOpen(!open), Boolean(slug));

  const sections = useMemo(
    () =>
      open && serverWorkspaces
        ? getWorkspaceSwitcherSections(serverWorkspaces, {
            query,
            recentIds,
            currentWorkspaceId,
          })
        : [],
    [open, serverWorkspaces, query, recentIds, currentWorkspaceId]
  );
  // Live status updates keep the highlighted row; a new query starts at the top.
  const ids = sections.flatMap((section) => section.workspaces.map((workspace) => workspace.id));
  const value = ids.includes(selected) ? selected : (ids[0] ?? '');

  const openWorkspace = (workspace: ServerWorkspace) => {
    navigatedRef.current = true;
    setSwitcherOpen(false);
    void navigate(getWorkspacePath(slug, workspace));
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
        <DialogTitle className="sr-only">Switch workspace</DialogTitle>
        <DialogDescription className="sr-only">
          Type to filter this project's workspaces by name, branch, issue or pull request, then
          press Enter to open one.
        </DialogDescription>
        {serverWorkspaces === undefined ? (
          // Outside the command list, whose Enter handling would swallow the retry button's.
          serverWorkspacesError ? (
            <QueryErrorState
              title="Couldn't load workspaces"
              error={serverWorkspacesError}
              onRetry={serverWorkspacesError.retry}
              isRetrying={serverWorkspacesError.isRetrying}
            />
          ) : (
            <Loading size="compact" message="Loading workspaces…" className="min-h-36" />
          )
        ) : (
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
                setQuery(next);
                setSelected('');
              }}
              // Also when the list arrives after opening, replacing the loading state.
              autoFocus
              maxLength={200}
              placeholder="Switch to workspace…"
              aria-label="Filter workspaces"
              className="h-12 text-base sm:text-sm"
            />
            <CommandList
              aria-label="Workspaces"
              className="max-h-[min(24rem,55dvh)] min-h-24 scroll-py-2 p-2"
            >
              {sections.length === 0 ? (
                <p
                  role="status"
                  className="flex min-h-20 items-center justify-center text-sm text-muted-foreground"
                >
                  {query.trim() ? 'No other workspace matches' : 'No other workspaces yet'}
                </p>
              ) : (
                sections.map((section) => (
                  <CommandGroup key={section.label} heading={section.label} className="p-0">
                    {section.workspaces.map((workspace) => (
                      <SwitcherRow
                        key={workspace.id}
                        workspace={workspace}
                        query={query}
                        onSelect={openWorkspace}
                      />
                    ))}
                  </CommandGroup>
                ))
              )}
            </CommandList>
          </Command>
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
