import {
  compareAttention,
  compareCreated,
  compareDoneEntry,
} from '@/client/lib/workspace-attention';
import type { ServerWorkspace } from './sidebar-workspace';

export interface SidebarWorkspaceGroups {
  waiting: ServerWorkspace[];
  working: ServerWorkspace[];
  done: ServerWorkspace[];
}

export function groupWorkspacesForSidebar(workspaces: ServerWorkspace[]): SidebarWorkspaceGroups {
  return {
    waiting: workspaces
      .filter((workspace) => workspace.kanbanColumn === 'WAITING')
      .sort(compareAttention),
    working: workspaces
      .filter((workspace) => workspace.kanbanColumn === 'WORKING')
      .sort(compareCreated),
    done: workspaces
      .filter((workspace) => workspace.kanbanColumn === 'DONE')
      .sort(compareDoneEntry),
  };
}
