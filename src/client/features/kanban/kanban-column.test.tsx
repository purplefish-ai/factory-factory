// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { WorkspaceWithKanban } from './kanban-card';
import { type ColumnConfig, getKanbanColumns, KanbanColumn } from './kanban-column';

vi.mock('./kanban-card', () => ({ KanbanCard: () => null }));

const WORKING: ColumnConfig = { id: 'WORKING', label: 'Working', description: '' };
const WAITING: ColumnConfig = { id: 'WAITING', label: 'Waiting', description: '' };

function workspace(
  id: string,
  pendingRequestType: WorkspaceWithKanban['pendingRequestType'] = null
): WorkspaceWithKanban {
  return {
    ...createOptimisticWorkspaceSummary({
      id,
      projectId: 'project-1',
      name: id,
      ratchetEnabled: true,
    }),
    kanbanColumn: 'WAITING',
    pendingRequestType,
  };
}

function renderHeader(column: ColumnConfig, workspaces: WorkspaceWithKanban[]): Element {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <TooltipProvider>
      <KanbanColumn column={column} workspaces={workspaces} projectSlug="alpha" />
    </TooltipProvider>
  );
  return host.querySelector('[data-slot="kanban-column-header"]')!;
}

describe('KanbanColumn header', () => {
  it('marks Waiting while one of its workspaces needs an answer', () => {
    const header = renderHeader(WAITING, [workspace('a'), workspace('b', 'user_question')]);
    expect(
      header.querySelector('[data-slot="pending-request-indicator"]')?.getAttribute('aria-label')
    ).toBe('Waiting for your answer to a question');
  });

  it('uses the generic needs-you label when the requests differ', () => {
    const header = renderHeader(WAITING, [
      workspace('a', 'permission_request'),
      workspace('b', 'user_question'),
    ]);
    expect(
      header.querySelector('[data-slot="pending-request-indicator"]')?.getAttribute('aria-label')
    ).toBe('Waiting for your input to continue');
  });

  it('stays unmarked when nothing waits on the user', () => {
    expect(
      renderHeader(WAITING, [workspace('a')]).querySelector(
        '[data-slot="pending-request-indicator"]'
      )
    ).toBeNull();
  });

  it('marks only the Waiting column', () => {
    expect(
      renderHeader(WORKING, [workspace('a', 'user_question')]).querySelector(
        '[data-slot="pending-request-indicator"]'
      )
    ).toBeNull();
  });
});

describe('empty workspace columns', () => {
  it.each([
    ['WAITING', 'Nothing needs attention'],
    ['WORKING', 'No active workspaces'],
    ['DONE', 'No completed workspaces'],
  ])('shows the empty state for %s unless a filter is active', (id, message) => {
    const column = getKanbanColumns('GITHUB').find((entry) => entry.id === id)!;
    const render = (filtered: boolean) =>
      renderToStaticMarkup(
        <KanbanColumn column={column} workspaces={[]} projectSlug="alpha" filtered={filtered} />
      );
    expect(render(false)).toContain(message);
    expect(render(true)).toContain('No matching workspaces');
  });
});

describe('getKanbanColumns', () => {
  it('names the issue provider on the Todo column of a code project', () => {
    expect(getKanbanColumns('LINEAR')[0]?.label).toBe('Todo · My Linear Issues');
    expect(getKanbanColumns('GITHUB', 'CODE')[0]?.label).toBe('Todo · My GitHub Issues');
  });

  it('drops the issue provider from the Chief of Staff Todo column', () => {
    const columns = getKanbanColumns('GITHUB', 'CHIEF_OF_STAFF');
    expect(columns.map((column) => column.id)).toEqual(['ISSUES', 'WAITING', 'WORKING', 'DONE']);
    expect(columns[0]?.label).toBe('Todo');
  });
});
