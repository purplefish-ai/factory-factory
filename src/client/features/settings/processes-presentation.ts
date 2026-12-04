import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import { SessionStatus } from '@/shared/core';

export function getStatusBadgeVariant(
  status: string
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status.toUpperCase()) {
    case 'RUNNING':
      return 'default';
    case 'IDLE':
    case 'COMPLETED':
      return 'secondary';
    case 'FAILED':
      return 'destructive';
    default:
      return 'outline';
  }
}

interface AgentProcessSlot {
  workspaceId: string;
  workflow: string;
  status: string;
}

/**
 * Whether a listed session holds one of its workspace's session slots, as
 * `workspaceSessionSlotWhere` in the session accessor counts them: running or
 * idle, except a finished (idle) adversarial review. The accessor also checks
 * that the review started; every review in this list has a process, so it has.
 */
export function holdsSessionSlot(process: AgentProcessSlot): boolean {
  if (process.status !== SessionStatus.RUNNING && process.status !== SessionStatus.IDLE) {
    return false;
  }
  return !(
    process.workflow === ADVERSARIAL_REVIEW_WORKFLOW && process.status === SessionStatus.IDLE
  );
}

/** The most slot-holding sessions any one workspace has among the listed processes; 0 with none. */
export function highestSessionsPerWorkspace(agents: readonly AgentProcessSlot[]) {
  const counts = new Map<string, number>();
  for (const agent of agents) {
    if (holdsSessionSlot(agent)) {
      counts.set(agent.workspaceId, (counts.get(agent.workspaceId) ?? 0) + 1);
    }
  }
  return Math.max(0, ...counts.values());
}

/** A session that has ended has nothing left to stop. */
export function canStopSession(status: string): boolean {
  return status !== 'COMPLETED' && status !== 'FAILED';
}
