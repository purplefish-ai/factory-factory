import type { WorkspaceHeaderWorkspace } from './types';
export { groupWorkspacesForSidebar as groupWorkspaceSwitcherItems } from '@/client/layouts/app-shell/workspace-sidebar-grouping';

export function isWorkspaceMerged(
  workspace: Pick<WorkspaceHeaderWorkspace, 'prState' | 'ratchetState' | 'sidebarStatus'>
): boolean {
  return (
    workspace.prState === 'MERGED' ||
    workspace.ratchetState === 'MERGED' ||
    workspace.sidebarStatus?.ciState === 'MERGED'
  );
}

export function isWorkspaceClosed(
  workspace: Pick<WorkspaceHeaderWorkspace, 'prState' | 'sidebarStatus'>
): boolean {
  return workspace.prState === 'CLOSED' || workspace.sidebarStatus?.ciState === 'CLOSED';
}
