import { createLogger } from '@/backend/services/logger.service';
import type { sessionDataService } from '@/backend/services/session';
import type {
  workspaceDataService,
  workspacePrSnapshotService,
  WorkspaceSnapshotStore,
} from '@/backend/services/workspace';
import type { Prisma } from '@prisma-gen/client';

const logger = createLogger('workspace-follow-up');

interface Ports {
  sessionDataService: Pick<typeof sessionDataService, 'findWorkspaceIdForSession'>;
  workspaceDataService: Pick<typeof workspaceDataService, 'findById'>;
  workspacePrSnapshotService: Pick<typeof workspacePrSnapshotService, 'dismissCompletedPRs'>;
  workspaceSnapshotStore: Pick<WorkspaceSnapshotStore, 'upsert'>;
}

/** Only explicit human queue admission calls this; background prompts bypass it. */
export function createWorkspaceFollowUp(ports: Ports) {
  return async (sessionId: string, acceptedAt: Date): Promise<void> => {
    const workspaceId = await ports.sessionDataService.findWorkspaceIdForSession(sessionId);
    if (workspaceId === null) {
      return;
    }
    const changed = await ports.workspacePrSnapshotService.dismissCompletedPRs(
      workspaceId,
      acceptedAt
    );
    if (!changed) {
      return;
    }
    await publish(ports, workspaceId);
  };
}

export function stageWorkspaceFollowUp(ports: Ports) {
  return async (tx: Prisma.TransactionClient, workspaceId: string, acceptedAt: Date) => {
    const changed = await ports.workspacePrSnapshotService.dismissCompletedPRs(
      workspaceId,
      acceptedAt,
      tx
    );
    return changed ? () => publish(ports, workspaceId) : undefined;
  };
}

async function publish(ports: Ports, workspaceId: string) {
  try {
    // Anchor freshness before the async read so an archive during it wins.
    const timestamp = Date.now();
    const workspace = await ports.workspaceDataService.findById(workspaceId);
    if (!workspace || workspace.status === 'ARCHIVING' || workspace.status === 'ARCHIVED') {
      return;
    }
    ports.workspaceSnapshotStore.upsert(
      workspace.id,
      {
        projectId: workspace.projectId,
        prs: workspace.prs,
        prCollectionRevision: workspace.prCollectionRevision,
        prSummary: workspace.prSummary,
        prState: workspace.prState,
        prCiStatus: workspace.prCiStatus,
        ratchetState: workspace.ratchetState,
        hasMergeConflict: workspace.prHasMergeConflict,
      },
      'human_follow_up',
      timestamp
    );
  } catch (error) {
    // The durable admission has committed. Reconciliation retries publication.
    logger.warn('Workspace reopened; snapshot publication deferred', {
      workspaceId,
      error,
    });
  }
}
