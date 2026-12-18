import { BriefcaseIcon } from '@phosphor-icons/react/dist/csr/Briefcase';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { useMemo } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { ProjectIssuesState } from '@/client/features/project-issues';
import type { NormalizedIssue } from '@/client/lib/issue-normalization';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { KANBAN_COLUMN_CLASS_NAME } from './board-view';
import { InlineWorkspaceForm } from './inline-workspace-form';
import { IssueCard } from './issue-card';
import type { ColumnConfig } from './kanban-column';
import { KanbanColumnHeader } from './kanban-column-header';
import {
  useKanbanActions,
  useKanbanIssues,
  useKanbanState,
  useKanbanWorkspaces,
} from './kanban-context';

// Separate component for the Issues column
interface IssuesColumnProps {
  column: ColumnConfig;
  issues: NormalizedIssue[];
  projectId: string;
  onWorkspaceCreated?: () => void;
  filtered?: boolean;
}

/** What the built-in project is for; it has no issues to list. */
function ChiefOfStaffEmptyState() {
  return (
    <EmptyState
      size="compact"
      icon={BriefcaseIcon}
      title="Your Chief of Staff"
      description="Start a workspace to talk with it. It sees workspaces across your projects and proposes archiving finished ones for you to confirm. Later it will report on activity."
    />
  );
}

export function IssuesColumn({
  column,
  issues,
  projectId,
  onWorkspaceCreated,
  filtered,
}: IssuesColumnProps) {
  const { showInlineForm, projectSlug, projectKind } = useKanbanState();
  const { workspaces } = useKanbanWorkspaces();
  const { issuesStatus, isFetchingIssues, issuesError } = useKanbanIssues();
  const { setShowInlineForm, requestInlineForm, refetchIssues } = useKanbanActions();
  const existingNames = useMemo(() => workspaces?.map((w) => w.name) ?? [], [workspaces]);
  const isEmpty = issues.length === 0;
  const isMobile = useIsMobile();
  const isChiefOfStaff = isChiefOfStaffKind(projectKind);

  return (
    <div data-todo-column className={KANBAN_COLUMN_CLASS_NAME}>
      <KanbanColumnHeader label={column.label} count={isChiefOfStaff ? undefined : issues.length} />

      {/* Column Content */}
      <div className="flex flex-col gap-3 flex-1 md:overflow-y-auto p-3 min-h-0 rounded-b-lg bg-muted/50">
        {!(isMobile || showInlineForm) && (
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 w-full justify-start"
            onClick={requestInlineForm}
          >
            <PlusIcon />
            New workspace
          </Button>
        )}
        {showInlineForm ? (
          <InlineWorkspaceForm
            key={projectId}
            projectId={projectId}
            existingNames={existingNames}
            onCancel={() => setShowInlineForm(false)}
            onCreated={() => {
              setShowInlineForm(false);
              onWorkspaceCreated?.();
            }}
          />
        ) : null}
        {isChiefOfStaff ? <ChiefOfStaffEmptyState /> : null}
        {!isChiefOfStaff && (isEmpty || issuesStatus === 'error') && (
          <ProjectIssuesState
            status={issuesStatus}
            isRetrying={isFetchingIssues}
            filtered={filtered}
            error={issuesError}
            projectSlug={projectSlug}
            onRetry={refetchIssues}
          />
        )}
        {!isEmpty &&
          issues.map((issue) => (
            <div key={issue.id} className="shrink-0">
              <IssueCard issue={issue} projectId={projectId} />
            </div>
          ))}
      </div>
    </div>
  );
}
