import type {
  useSessionManagement,
  useWorkspaceData,
} from '@/client/routes/projects/workspaces/use-workspace-detail';

export type WorkspaceHeaderWorkspace = NonNullable<
  ReturnType<typeof useWorkspaceData>['workspace']
>;
export type WorkspaceSessionManagement = ReturnType<typeof useSessionManagement>;

export interface WorkspaceHeaderProps {
  attentionChatId?: string | null;
  workspace: WorkspaceHeaderWorkspace;
  workspaceId: string;
  availableIdes: WorkspaceSessionManagement['availableIdes'];
  preferredIde: WorkspaceSessionManagement['preferredIde'];
  openInIde: WorkspaceSessionManagement['openInIde'];
  archivePending: boolean;
  onArchiveRequest: () => void;
  handleQuickAction: WorkspaceSessionManagement['handleQuickAction'];
  running: boolean;
  isCreatingSession: boolean;
  hasChanges?: boolean;
}
