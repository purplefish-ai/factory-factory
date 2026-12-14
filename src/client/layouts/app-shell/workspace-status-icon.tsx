import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import { StatusDot, StatusIcon } from '@/client/components/status-indicators';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';

interface WorkspaceStatusIconProps {
  pendingRequestType?: 'permission_request' | 'plan_approval' | 'user_question' | null;
  isWorking?: boolean;
  needsUser?: boolean;
  done?: boolean;
  question?: { label: string; continuing: boolean } | null;
  sessionRuntimeErrorMessage?: string | null;
}

/** Every pending request is "needs you"; the icon says which kind, as on chat tabs. */
const PENDING_REQUEST_ICON_NAMES = {
  permission_request: 'permission-request',
  plan_approval: 'plan-approval',
  user_question: 'user-question',
} as const;

export function WorkspaceStatusIcon({
  pendingRequestType,
  isWorking,
  done,
  needsUser,
  question,
  sessionRuntimeErrorMessage,
}: WorkspaceStatusIconProps) {
  if (pendingRequestType) {
    const presentation = getPendingRequestPresentation(pendingRequestType);
    const name = PENDING_REQUEST_ICON_NAMES[pendingRequestType] ?? 'pending-request';
    return (
      <span
        role="img"
        aria-label={question?.label ?? presentation.label}
        title={question ? undefined : presentation.description}
        data-icon={name}
        className="relative inline-flex shrink-0"
      >
        <PendingRequestIcon type={pendingRequestType} />
      </span>
    );
  }

  if (sessionRuntimeErrorMessage) {
    return (
      <span data-icon="runtime-error" className="inline-flex shrink-0">
        <StatusIcon tone="danger" icon={WarningIcon} />
      </span>
    );
  }

  if (needsUser) {
    return (
      <span role="img" aria-label="Needs attention">
        <StatusIcon tone="attention" />
      </span>
    );
  }
  if (isWorking) {
    return (
      <span role="img" aria-label="Working">
        <StatusIcon tone="working" />
      </span>
    );
  }
  if (done) {
    return (
      <span role="img" aria-label="Done">
        <StatusIcon tone="neutral" icon={CheckIcon} />
      </span>
    );
  }
  return <StatusDot tone="neutral" />;
}
