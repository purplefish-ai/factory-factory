import {
  compareAttention,
  matchesTurnHandoff,
  visiblePendingRequestType,
} from '@/client/lib/workspace-attention';
import { getWorkspaceTarget, type WorkspaceTarget } from '@/client/lib/workspace-navigation';
import type { ServerWorkspace } from './sidebar-workspace';
import { groupWorkspacesForSidebar } from './workspace-sidebar-grouping';

/** Always step from the current row in the live sidebar order. */
export function getSidebarWorkspaceOrder(workspaces: ServerWorkspace[]): ServerWorkspace[] {
  const { waiting, working, done } = groupWorkspacesForSidebar(workspaces);
  return [...waiting, ...working, ...done];
}

/**
 * The workspace `step` places away from the current one, wrapping at the ends.
 * Outside a workspace, "next" starts at the top and "previous" at the bottom.
 */
export function getAdjacentWorkspaceId(
  orderedIds: readonly string[],
  currentId: string | undefined,
  step: 1 | -1
): string | null {
  if (orderedIds.length === 0) {
    return null;
  }
  const index = currentId ? orderedIds.indexOf(currentId) : -1;
  if (index < 0) {
    return (step === 1 ? orderedIds[0] : orderedIds.at(-1)) ?? null;
  }
  const next = orderedIds[(index + step + orderedIds.length) % orderedIds.length];
  return next === currentId ? null : (next ?? null);
}

/** Keep a single row in the UI, but let the shortcut reach each chat in oldest-first order. */
export function getAdjacentAttentionTarget(
  ordered: readonly ServerWorkspace[],
  currentId: string | undefined,
  sessionId: string | null,
  step: 1 | -1 = 1
): WorkspaceTarget | null {
  const targets = ordered
    .filter((workspace) => workspace.kanbanColumn === 'WAITING')
    .flatMap((workspace) => {
      const explicit = visiblePendingRequestType(workspace);
      const sessions = workspace.sessionSummaries?.filter((session) =>
        explicit
          ? session.pendingRequestType
          : matchesTurnHandoff(workspace.statusReason?.code, session.inferredAction) &&
            !session.inferredAction?.delegatedMerge
      );
      if (!explicit && workspace.statusReason?.code === 'TURN_ACTION' && !sessions?.length) {
        return [];
      }
      return sessions?.length
        ? sessions.map((session) => ({ ...workspace, sessionSummaries: [session] }))
        : [workspace];
    })
    .sort(
      (a, b) =>
        compareAttention(a, b) ||
        (a.sessionSummaries?.[0]?.sessionId ?? '').localeCompare(
          b.sessionSummaries?.[0]?.sessionId ?? ''
        )
    )
    .map(getWorkspaceTarget);
  const index = targets.findIndex(
    (target) =>
      target.workspaceId === currentId && (!target.sessionId || target.sessionId === sessionId)
  );
  if (index === -1) {
    return (step === 1 ? targets[0] : targets.at(-1)) ?? null;
  }
  return targets.length > 1
    ? (targets[(index + step + targets.length) % targets.length] ?? null)
    : null;
}
