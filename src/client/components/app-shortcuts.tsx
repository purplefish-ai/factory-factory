import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useNavigationProjects, useNavigationWorkspaces } from '@/client/features/navigation';
import { KeyboardShortcutsDialog, useShortcut } from '@/client/features/shortcuts';
import {
  getProjectNewWorkspacePath,
  getProjectSectionPath,
  type ProjectSection,
} from '@/client/lib/project-navigation';
import {
  getAdjacentWorkspaceId,
  getNextWorkspaceNeedingInput,
  getSidebarWorkspaceOrder,
} from './workspace-shortcut-navigation';

/** Settings entry point; update here when settings sections get their own URLs. */
export const SETTINGS_PATH = '/admin';
const PROJECTS_PATH = '/projects';

function useWorkspaceShortcuts() {
  const navigate = useNavigate();
  const { selectedProjectId, selectedProjectSlug } = useNavigationProjects();
  const { serverWorkspaces, currentWorkspaceId, needsAttention } = useNavigationWorkspaces();
  const slug = selectedProjectId ? selectedProjectSlug : '';
  const ordered = useMemo(
    () => getSidebarWorkspaceOrder(serverWorkspaces ?? []),
    [serverWorkspaces]
  );
  const openWorkspace = (workspaceId: string | null) => {
    if (!workspaceId) {
      return false;
    }
    void navigate(
      `${getProjectSectionPath(slug, 'workspaces')}/${encodeURIComponent(workspaceId)}`
    );
    return true;
  };
  const step = (direction: 1 | -1) =>
    openWorkspace(
      getAdjacentWorkspaceId(
        ordered.map((workspace) => workspace.id),
        currentWorkspaceId,
        direction
      )
    );
  const hasWorkspaces = Boolean(slug) && ordered.length > 0;

  useShortcut('workspace.next', () => step(1), hasWorkspaces);
  useShortcut('workspace.previous', () => step(-1), hasWorkspaces);
  useShortcut(
    'workspace.nextNeedsInput',
    () => {
      const next = getNextWorkspaceNeedingInput(ordered, currentWorkspaceId, needsAttention);
      if (!next) {
        toast('No other workspace needs input');
        return;
      }
      openWorkspace(next);
    },
    hasWorkspaces
  );

  const goToSection = (section: ProjectSection) => {
    void navigate(getProjectSectionPath(slug, section));
  };
  useShortcut('nav.board', () => goToSection('workspaces'), Boolean(slug));
  useShortcut('nav.agents', () => goToSection('agents'), Boolean(slug));
  useShortcut('nav.reviews', () => goToSection('reviews'), Boolean(slug));
  useShortcut('nav.newWorkspace', () => {
    void navigate(slug ? getProjectNewWorkspacePath(slug) : PROJECTS_PATH);
  });
  useShortcut('nav.settings', () => {
    void navigate(SETTINGS_PATH);
  });
  useShortcut('nav.projects', () => {
    void navigate(PROJECTS_PATH);
  });
}

/**
 * App-wide shortcut handlers (sidebar, navigation, workspace switching) and the
 * "?" help dialog. Rendered once inside the app layout.
 */
export function AppShortcuts() {
  const [helpOpen, setHelpOpen] = useState(false);

  useShortcut('app.showShortcuts', () => {
    setHelpOpen(true);
  });
  useWorkspaceShortcuts();

  return <KeyboardShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />;
}
