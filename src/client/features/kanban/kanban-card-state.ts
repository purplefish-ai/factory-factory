import { findWorkspaceSessionRuntimeError } from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';

/**
 * What a board card shows for one row of the project workspace list. Every row
 * carries a status reason, so every card has a body below its title.
 */
export interface KanbanCardState {
  isArchived: boolean;
  ratchetEnabled: boolean;
  /** The first session runtime error, shown in the title and the card body. */
  sessionRuntimeError: string | null;
  showBranch: boolean;
}

export function deriveCardState(workspace: WorkspaceSummary<Date>): KanbanCardState {
  const isArchived = workspace.status === 'ARCHIVING' || workspace.status === 'ARCHIVED';
  const ratchetEnabled = workspace.ratchetEnabled ?? true;
  const sessionRuntimeError = findWorkspaceSessionRuntimeError(workspace.sessionSummaries)?.message;
  return {
    isArchived,
    ratchetEnabled,
    sessionRuntimeError: sessionRuntimeError ?? null,
    showBranch: Boolean(workspace.branchName),
  };
}
