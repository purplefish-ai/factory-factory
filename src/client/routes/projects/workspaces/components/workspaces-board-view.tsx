import { useEffect } from 'react';
import { HeaderRightSlot } from '@/client/components/app-header-context';
import {
  KanbanBoard,
  KanbanControls,
  KanbanImageDropZone,
  KanbanProvider,
  useKanbanActions,
} from '@/client/features/kanban';
import { ProjectHeader } from '@/client/layouts/app-shell/project-header';
import type { IssueProvider } from '@/shared/core';
import type { ProjectKind } from '@/shared/core/enums';

function BoardHeaderSlot({ project }: { project: { id: string; slug: string; name: string } }) {
  return (
    <>
      <ProjectHeader project={project} />
      <HeaderRightSlot>
        <KanbanControls />
      </HeaderRightSlot>
    </>
  );
}

/**
 * Opens the inline form for a one-shot URL request (e.g. the retired
 * `/workspaces/new` route), then lets the route consume the request.
 */
function useNewWorkspaceFormRequest(requested: boolean, onOpened: (() => void) | undefined) {
  const { requestInlineForm } = useKanbanActions();
  useEffect(() => {
    if (!requested) {
      return;
    }
    requestInlineForm();
    onOpened?.();
  }, [requested, requestInlineForm, onOpened]);
}

function BoardBody({
  projectId,
  openNewWorkspaceForm,
  onNewWorkspaceFormOpened,
}: {
  projectId: string;
  openNewWorkspaceForm: boolean;
  onNewWorkspaceFormOpened: (() => void) | undefined;
}) {
  useNewWorkspaceFormRequest(openNewWorkspaceForm, onNewWorkspaceFormOpened);
  return (
    <KanbanImageDropZone projectId={projectId}>
      <div className="flex flex-col h-full px-3 pb-3 md:p-6 gap-3 md:gap-4">
        <div className="flex-1 min-h-0">
          <KanbanBoard />
        </div>
      </div>
    </KanbanImageDropZone>
  );
}

export function WorkspacesBoardView({
  projectId,
  projects,
  projectName,
  slug,
  issueProvider,
  projectKind,
  openNewWorkspaceForm = false,
  onNewWorkspaceFormOpened,
}: {
  projectId: string;
  projectName?: string;
  projects: Array<{ id: string; slug: string; name: string }> | undefined;
  slug: string;
  issueProvider: IssueProvider;
  projectKind?: ProjectKind;
  openNewWorkspaceForm?: boolean;
  onNewWorkspaceFormOpened?: () => void;
}) {
  return (
    <KanbanProvider
      key={projectId}
      projectId={projectId}
      projectSlug={slug}
      issueProvider={issueProvider}
      projectKind={projectKind}
    >
      <BoardHeaderSlot
        project={
          projects?.find((candidate) => candidate.id === projectId) ?? {
            id: projectId,
            slug,
            name: projectName ?? slug,
          }
        }
      />
      <BoardBody
        projectId={projectId}
        openNewWorkspaceForm={openNewWorkspaceForm}
        onNewWorkspaceFormOpened={onNewWorkspaceFormOpened}
      />
    </KanbanProvider>
  );
}
