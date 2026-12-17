import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { createLogger } from '@/backend/services/logger.service';
import {
  submitHuman,
  cancelHuman,
  promptStatus,
  decidePrompt,
  startSubmissionReconciler,
} from '@/backend/services/session';
import type {
  workspaceDataService,
  workspacePrSnapshotService,
  WorkspaceSnapshotStore,
} from '@/backend/services/workspace';
import type { Prisma } from '@prisma-gen/client';

const logger = createLogger('workspace-follow-up');

interface Ports {
  workspaceDataService: Pick<typeof workspaceDataService, 'findById'>;
  workspacePrSnapshotService: Pick<typeof workspacePrSnapshotService, 'dismissCompletedPRs'>;
  workspaceSnapshotStore: Pick<WorkspaceSnapshotStore, 'upsert'>;
}

export function createHumanPrompts(
  ports: () => Ports & {
    sessionDispatchService: Parameters<typeof decidePrompt>[0]['sessionDispatchService'];
    acpRuntimeManager: Parameters<typeof decidePrompt>[0]['acpRuntimeManager'];
    sessionDomainService: Parameters<typeof startSubmissionReconciler>[0];
  }
) {
  let stopScan: ReturnType<typeof startSubmissionReconciler> | undefined;
  return {
    submitHuman: (input: Parameters<typeof submitHuman>[0]) =>
      submitHuman(input, ports().sessionDomainService, stageWorkspaceFollowUp(ports())),
    cancelHuman: (...args: Parameters<typeof cancelHuman>) =>
      applicationUpdateAdmission.run(() => cancelHuman(...args)),
    promptStatus,
    decide: (input: Parameters<typeof decidePrompt>[1]) =>
      applicationUpdateAdmission.run(() => decidePrompt(ports(), input)),
    start: () => {
      stopScan = startSubmissionReconciler(ports().sessionDomainService, (id) =>
        ports().sessionDispatchService.tryDispatchNextMessage(id)
      );
    },
    stop: async () => {
      await stopScan?.();
    },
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
