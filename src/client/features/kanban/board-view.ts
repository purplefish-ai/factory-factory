import type { NormalizedIssue } from '@/client/lib/issue-normalization';
import {
  compareActivity,
  compareAttention,
  compareCreated,
  compareDoneEntry,
} from '@/client/lib/workspace-attention';
import type { KanbanColumn } from '@/shared/core';
import type { WorkspaceWithKanban } from './kanban-card';

/** Every board column, its loading skeleton included: stacked on phones, side by side from `md`. */
export const KANBAN_COLUMN_CLASS_NAME =
  'flex flex-col w-full md:flex-1 md:min-w-[280px] md:max-w-[440px] md:h-full';

export function filterBoardWorkspaces(rows: WorkspaceWithKanban[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  if (!query) {
    return rows;
  }
  return rows.filter((row) =>
    [row.name, row.branchName, row.conversationSummary?.summary].some((value) =>
      value?.toLocaleLowerCase().includes(query)
    )
  );
}

export type WaitingSortOrder = 'attention' | 'latest-message' | 'created';

export function sortBoardWorkspaces(
  rows: WorkspaceWithKanban[],
  waitingSortOrder: WaitingSortOrder = 'attention'
) {
  return [...rows].sort((a, b) => {
    if (a.kanbanColumn === 'DONE' && b.kanbanColumn === 'DONE') {
      return compareDoneEntry(a, b);
    }
    if (a.kanbanColumn === 'WAITING' && b.kanbanColumn === 'WAITING') {
      if (waitingSortOrder === 'attention') {
        return compareAttention(a, b);
      }
      if (waitingSortOrder === 'latest-message') {
        return compareActivity(a, b);
      }
    }
    return compareCreated(a, b);
  });
}

export function filterBoardIssues(issues: NormalizedIssue[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  if (!query) {
    return issues;
  }
  return issues.filter((issue) =>
    `${issue.title} ${issue.displayId}`.toLocaleLowerCase().includes(query)
  );
}

/** The board sorts visible rows independently of the shared workspace snapshot. */
export function groupBoardWorkspaces(
  workspaces: WorkspaceWithKanban[],
  search: string,
  waitingSortOrder: WaitingSortOrder
) {
  const grouped: Record<KanbanColumn, WorkspaceWithKanban[]> = {
    WORKING: [],
    WAITING: [],
    DONE: [],
  };
  for (const workspace of filterBoardWorkspaces(workspaces, search)) {
    const column = workspace.kanbanColumn;
    if (column) {
      grouped[column]?.push(workspace);
    }
  }
  for (const column of Object.keys(grouped) as KanbanColumn[]) {
    grouped[column] = sortBoardWorkspaces(grouped[column], waitingSortOrder);
  }
  return grouped;
}
