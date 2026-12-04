import { hasWorkspaceLinks } from '@/client/lib/workspace-links';
import { findWorkspaceSessionRuntimeError } from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/** What a board card shows for one row of the project workspace list. */
export interface KanbanCardState {
  isArchived: boolean;
  ratchetEnabled: boolean;
  /** The first session runtime error, shown in the title and the card body. */
  sessionRuntimeError: string | null;
  showBranch: boolean;
  /** Whether the card has a body below its title. */
  hasMetadata: boolean;
}

export function deriveCardState(workspace: WorkspaceSummary<Date>): KanbanCardState {
  const isArchived = workspace.status === 'ARCHIVING' || workspace.status === 'ARCHIVED';
  const ratchetEnabled = workspace.ratchetEnabled ?? true;
  const sessionRuntimeError = findWorkspaceSessionRuntimeError(workspace.sessionSummaries)?.message;
  const showBranch = Boolean(workspace.branchName);
  const hasMetadata =
    Boolean(workspace.conversationSummary) ||
    Boolean(workspace.statusReason) ||
    showBranch ||
    hasWorkspaceLinks(workspace) ||
    !!sessionRuntimeError ||
    workspace.creationSource === 'CHILD_WORKSPACE' ||
    Boolean(workspace.parentWorkspace || workspace.childWorkspaceCount);
  return {
    isArchived,
    ratchetEnabled,
    sessionRuntimeError: sessionRuntimeError ?? null,
    showBranch,
    hasMetadata,
  };
}
