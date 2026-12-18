import { eventRunResults } from '@/backend/services/agent-definition';
import type { WorkspaceDeletionCapture } from '@/backend/services/workspace';
import { compactAgentRunResult } from '@/shared/agent-run-result';

/** The deletion capture plus the activity ledger's snapshot of who the workspace was. */
export function createWorkspaceDeletionCapture(activityLedger: {
  snapshotDeletedWorkspace: (
    tx: Parameters<WorkspaceDeletionCapture>[0],
    workspace: Parameters<WorkspaceDeletionCapture>[1]
  ) => Promise<void>;
}): WorkspaceDeletionCapture {
  return async (tx, snapshot) => {
    await captureWorkspaceRunResults(tx, snapshot);
    // Best effort and last: it never throws, so the delete cannot fail because of it.
    await activityLedger.snapshotDeletedWorkspace(tx, snapshot);
  };
}

/** Runs only inside the workspace owner's deletion transaction. */
export const captureWorkspaceRunResults: WorkspaceDeletionCapture = (tx, snapshot) =>
  eventRunResults.captureWorkspace(tx, {
    workspaceId: snapshot.workspaceId,
    projectId: snapshot.projectId,
    originRunId: snapshot.originRunId,
    result: compactAgentRunResult(snapshot.prs),
  });
