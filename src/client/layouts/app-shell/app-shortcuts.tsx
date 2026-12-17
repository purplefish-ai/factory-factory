import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useMarkAttentionDone } from '@/client/components/mark-attention-done';
import {
  useActiveChatRef,
  useNavigationProjects,
  useNavigationWorkspaces,
} from '@/client/features/navigation';
import { KeyboardShortcutsDialog, useShortcut } from '@/client/features/shortcuts';
import {
  getProjectNewWorkspacePath,
  getProjectSectionPath,
  type ProjectSection,
} from '@/client/lib/project-navigation';
import { attentionDismissal } from '@/client/lib/workspace-attention';
import {
  getWorkspacePath,
  WORKSPACE_SWITCH_STATE,
  workspaceTargetPath,
} from '@/client/lib/workspace-navigation';
import {
  getAdjacentWorkspaceId,
  getAdjacentAttentionTarget,
  getSidebarWorkspaceOrder,
} from './workspace-shortcut-navigation';
import { WorkspaceSwitcher } from './workspace-switcher';

/** Settings entry point; update here when settings sections get their own URLs. */
export const SETTINGS_PATH = '/admin';
const PROJECTS_PATH = '/projects';

function useWorkspaceShortcuts() {
  const navigate = useNavigate();
  const { selectedProjectId, selectedProjectSlug } = useNavigationProjects();
  const activeChat = useActiveChatRef();
  const { serverWorkspaces, currentWorkspaceId } = useNavigationWorkspaces();
  const slug = selectedProjectId ? selectedProjectSlug : '';
  const ordered = useMemo(
    () => getSidebarWorkspaceOrder(serverWorkspaces ?? []),
    [serverWorkspaces]
  );
  // Repeats can beat the route render. Any committed navigation, including a
  // link to another chat in the same workspace, supersedes the requested row.
  const { key: navigationKey } = useLocation();
  const stepFrom = useRef(currentWorkspaceId);
  useLayoutEffect(() => {
    stepFrom.current = currentWorkspaceId;
  }, [currentWorkspaceId, navigationKey]);
  const step = (direction: 1 | -1) => {
    const workspaceId = getAdjacentWorkspaceId(
      ordered.map((workspace) => workspace.id),
      stepFrom.current,
      direction
    );
    const workspace = ordered.find((item) => item.id === workspaceId);
    if (!workspace) {
      return false;
    }
    stepFrom.current = workspace.id;
    void navigate(getWorkspacePath(slug, workspace), { state: WORKSPACE_SWITCH_STATE });
    return true;
  };
  const hasWorkspaces = Boolean(slug) && ordered.length > 0;

  const canStep = hasWorkspaces && (ordered.length > 1 || ordered[0]?.id !== currentWorkspaceId);
  useShortcut('workspace.next', () => step(1), canStep);
  useShortcut('workspace.previous', () => step(-1), canStep);

  const stepAttention = (direction: 1 | -1) => {
    const next = getAdjacentAttentionTarget(
      ordered,
      currentWorkspaceId,
      activeChat?.current ?? null,
      direction
    );
    if (!next) {
      toast('Nothing else needs attention');
      return;
    }
    void navigate(workspaceTargetPath(slug, next));
  };
  useShortcut('workspace.previousNeedsInput', () => stepAttention(-1), hasWorkspaces);
  useShortcut('workspace.nextNeedsInput', () => stepAttention(1), hasWorkspaces);

  const { markDone, pending } = useMarkAttentionDone();
  const current = ordered.find((row) => row.id === currentWorkspaceId);
  const target = () => current && attentionDismissal(current, activeChat?.current ?? null);
  useShortcut(
    'workspace.doneAndNext',
    () => {
      const item = target();
      if (!current || !item) {
        return;
      }
      const next = getAdjacentAttentionTarget(ordered, current.id, item.sessionId);
      markDone(current, item, () => {
        if (next) {
          void navigate(workspaceTargetPath(slug, next));
        }
      });
    },
    hasWorkspaces && !pending && Boolean(current),
    () => Boolean(target())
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
 * App-wide shortcut handlers (sidebar, navigation, workspace switching), the
 * "?" help dialog and the ⌘P workspace switcher. Rendered once inside the app layout.
 */
export function AppShortcuts() {
  const [helpOpen, setHelpOpen] = useState(false);

  useShortcut('app.showShortcuts', () => {
    setHelpOpen(true);
  });
  useWorkspaceShortcuts();

  return (
    <>
      <KeyboardShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <WorkspaceSwitcher />
    </>
  );
}
