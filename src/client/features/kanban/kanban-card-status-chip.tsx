import { StatusChip } from '@/client/components/status-indicators';
import { getCiVisualLabel } from '@/client/lib/pr-status-presentation';
import type { WorkspaceStatusReason } from '@/shared/workspace-status-reason';

function getKanbanStatusLabel(statusReason: WorkspaceStatusReason): string {
  return statusReason.code === 'WAITING_FOR_CI' ? getCiVisualLabel('RUNNING') : statusReason.label;
}

export function KanbanStatusChip({ statusReason }: { statusReason: WorkspaceStatusReason }) {
  return (
    <StatusChip tone={statusReason.tone} data-testid="kanban-status-chip">
      {getKanbanStatusLabel(statusReason)}
    </StatusChip>
  );
}
