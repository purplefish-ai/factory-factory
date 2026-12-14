import { StatusChip } from '@/client/components/status-indicators';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { getCiVisualLabel } from '@/client/lib/pr-status-presentation';
import type { PendingRequestType } from '@/shared/pending-request-types';
import type {
  WorkspaceStatusReason,
  WorkspaceStatusReasonCode,
} from '@/shared/workspace-status-reason';

/** Reasons that mean a session is blocked on the user, keyed to the request they show. */
const PENDING_REQUEST_TYPE_BY_STATUS_CODE: Partial<
  Record<WorkspaceStatusReasonCode, PendingRequestType>
> = {
  NEEDS_PERMISSION: 'permission_request',
  NEEDS_PLAN_APPROVAL: 'plan_approval',
  NEEDS_ANSWER: 'user_question',
};

function getKanbanStatusLabel(statusReason: WorkspaceStatusReason): string {
  return statusReason.code === 'WAITING_FOR_CI' ? getCiVisualLabel('RUNNING') : statusReason.label;
}

export function KanbanStatusChip({ statusReason }: { statusReason: WorkspaceStatusReason }) {
  const pendingRequestType = PENDING_REQUEST_TYPE_BY_STATUS_CODE[statusReason.code];
  const tone =
    statusReason.needsUser && statusReason.tone !== 'danger' ? 'attention' : statusReason.tone;
  return (
    <StatusChip
      tone={tone}
      className={
        statusReason.code === 'TURN_ACTION'
          ? 'min-w-0 max-w-full shrink whitespace-normal [overflow-wrap:anywhere]'
          : undefined
      }
      icon={
        pendingRequestType
          ? getPendingRequestPresentation(pendingRequestType).icon
          : tone === 'working' || tone === 'attention'
      }
      data-testid="kanban-status-chip"
    >
      {getKanbanStatusLabel(statusReason)}
    </StatusChip>
  );
}
