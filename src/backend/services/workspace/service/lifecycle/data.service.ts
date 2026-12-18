import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { backupCollisionsAccessor } from '@/backend/services/workspace/resources/backup-collisions.accessor';
import { workspaceDetailReadAccessor } from '@/backend/services/workspace/resources/workspace-detail-read.accessor';
import { workspaceLaunchOriginAccessor } from '@/backend/services/workspace/resources/workspace-launch-origin.accessor';
import { workspaceMetadataAccessor } from '@/backend/services/workspace/resources/workspace-metadata.accessor';
import { workspacePrAccessor } from '@/backend/services/workspace/resources/workspace-pr.accessor';
import { workspaceRatchetAccessor } from '@/backend/services/workspace/resources/workspace-ratchet.accessor';
import { workspaceAccessor } from '@/backend/services/workspace/resources/workspace.accessor';
import type { WorkspaceDeletionCapture } from '@/backend/services/workspace/types';
import type { Prisma, Workspace, WorkspaceProviderSelection } from '@prisma-gen/client';
import { AcceptedBranchPublisher, type AcceptedWorkspaceBranch } from './accepted-branch';

class WorkspaceDataService {
  readonly restorePeriodicTaskLinks: typeof workspaceAccessor.restorePeriodicTaskLinks = (
    ...args
  ) => workspaceAccessor.restorePeriodicTaskLinks(...args);
  readonly readBackupIdentities: typeof backupCollisionsAccessor.readIdentities = (tx, input) =>
    backupCollisionsAccessor.readIdentities(tx, input);
  readonly findBackupEventConflicts: typeof backupCollisionsAccessor.findEventConflicts = (
    tx,
    events
  ) => backupCollisionsAccessor.findEventConflicts(tx, events);

  private deletionCapture: WorkspaceDeletionCapture | null = null;

  configureDeletionCapture(capture: WorkspaceDeletionCapture) {
    this.deletionCapture = capture;
  }

  readonly reserveMetadata = (workspaceId: string, requestId: string) =>
    workspaceMetadataAccessor.reserve(workspaceId, requestId);
  readonly acceptMetadata: typeof workspaceMetadataAccessor.accept = (input) =>
    workspaceMetadataAccessor.accept(input);

  private readonly acceptedBranches = new AcceptedBranchPublisher();

  subscribeAcceptedBranch(listener: (row: AcceptedWorkspaceBranch) => void): () => void {
    return this.acceptedBranches.subscribe(listener);
  }

  async readEventOrigin(input: { projectId: string; workspaceId: string }) {
    const result = await this.readEventOriginWithWorkspaceStatus(input);
    return result?.origin ?? null;
  }

  readEventOriginWithWorkspaceStatus(
    input: { projectId: string; workspaceId: string; originalSessionId?: string },
    tx?: Prisma.TransactionClient
  ) {
    const parsed = z
      .strictObject({
        projectId: z.string().min(1).max(256),
        workspaceId: z.string().min(1).max(256),
        originalSessionId: z.string().min(1).max(256).optional(),
      })
      .parse(input);
    return workspaceLaunchOriginAccessor.read(parsed, tx);
  }

  readonly findById = (id: string) => workspaceAccessor.findById(id);
  readonly bindInitialInstruction: typeof workspaceAccessor.bindInitialInstruction = (...args) =>
    workspaceAccessor.bindInitialInstruction(...args);
  readonly findInitialMessageContext = (id: string) =>
    workspaceDetailReadAccessor.findInitialMessageContext(id);
  readonly findMetadataContext = (id: string) => workspaceMetadataAccessor.findContext(id);
  readonly findByIdWithProject = (id: string) => workspaceAccessor.findByIdWithProject(id);
  readonly findDetailById = (id: string) => workspaceDetailReadAccessor.findDetailById(id);
  readonly findWorktreeContext = (id: string) =>
    workspaceDetailReadAccessor.findWorktreeContext(id);
  readonly findLinkedLinearIssueContext = (id: string) =>
    workspaceDetailReadAccessor.findLinkedLinearIssueContext(id);
  readonly findPRRecoveryContext = (id: string) =>
    workspaceDetailReadAccessor.findPRRecoveryContext(id);
  readonly findActivityIdentity = (id: string) =>
    workspaceDetailReadAccessor.findActivityIdentity(id);
  readonly findActivityBackfillPage = (
    input: Parameters<typeof workspaceDetailReadAccessor.findActivityBackfillPage>[0]
  ) => workspaceDetailReadAccessor.findActivityBackfillPage(input);
  readonly findInitStatus = (id: string) => workspaceDetailReadAccessor.findInitStatus(id);
  readonly exists = (id: string) => workspaceAccessor.exists(id);
  readonly findFixerContext = (id: string) => workspaceAccessor.findFixerContext(id);
  readonly findStatusSnapshot = (id: string) => workspaceAccessor.findStatusSnapshot(id);
  readonly findPRContext = (id: string) => workspaceAccessor.findPRContext(id);
  readonly findPRState = (id: string, prId?: string) => workspacePrAccessor.findPRState(id, prId);
  readonly findRatchetProjection = (id: string) =>
    workspaceRatchetAccessor.findSnapshotProjection(id);
  readonly findByProjectId = (projectId: string) => workspaceAccessor.findByProjectId(projectId);
  readonly findIssueLinksByProjectId = (projectId: string) =>
    workspaceAccessor.findIssueLinksByProjectId(projectId);
  readonly findByIdsWithProject = (ids: string[]) => workspaceAccessor.findByIdsWithProject(ids);

  /** Persist the board's observed entry into Done so the order survives restarts. */
  recordDoneEntry(id: string, doneSince: string | null): Promise<void> {
    return workspaceAccessor.setDoneAt(id, doneSince === null ? null : new Date(doneSince));
  }

  recordSessionPresence(id: string): Promise<void> {
    return workspaceAccessor.markHasHadSessions(id);
  }

  setBranchNameAndClearAutoGenerated(id: string, branchName: string) {
    return this.acceptedBranches.accept(id, () =>
      workspaceAccessor.setBranchNameAndClearDiscoverySchedule(id, branchName)
    );
  }

  resetPRDiscoveryBackoff(id: string) {
    return workspacePrAccessor.resetDiscoveryBackoff(id);
  }

  clearAutoGeneratedBranch(id: string) {
    return workspaceAccessor.update(id, {
      isAutoGeneratedBranch: false,
    });
  }

  rename(id: string, name: string) {
    return workspaceMetadataAccessor.renameAndPin(id, name);
  }

  update(
    id: string,
    data: {
      defaultSessionProvider?: WorkspaceProviderSelection;
    }
  ) {
    return workspaceAccessor.update(id, {
      defaultSessionProvider: data.defaultSessionProvider,
    });
  }

  delete(id: string): Promise<Workspace> {
    if (!this.deletionCapture) {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        'Workspace deletion result capture is unavailable'
      );
    }
    return workspaceAccessor.delete(id, this.deletionCapture);
  }
}

export const workspaceDataService = new WorkspaceDataService();
