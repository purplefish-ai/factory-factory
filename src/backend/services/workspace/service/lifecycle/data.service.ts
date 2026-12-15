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
  restorePeriodicTaskLinks(...args: Parameters<typeof workspaceAccessor.restorePeriodicTaskLinks>) {
    return workspaceAccessor.restorePeriodicTaskLinks(...args);
  }

  readBackupIdentities(
    tx: Prisma.TransactionClient,
    input: Parameters<typeof backupCollisionsAccessor.readIdentities>[1]
  ) {
    return backupCollisionsAccessor.readIdentities(tx, input);
  }
  findBackupEventConflicts(
    tx: Prisma.TransactionClient,
    events: Parameters<typeof backupCollisionsAccessor.findEventConflicts>[1]
  ) {
    return backupCollisionsAccessor.findEventConflicts(tx, events);
  }
  private deletionCapture: WorkspaceDeletionCapture | null = null;

  configureDeletionCapture(capture: WorkspaceDeletionCapture) {
    this.deletionCapture = capture;
  }
  reserveMetadata(workspaceId: string, requestId: string) {
    return workspaceMetadataAccessor.reserve(workspaceId, requestId);
  }

  acceptMetadata(input: Parameters<typeof workspaceMetadataAccessor.accept>[0]) {
    return workspaceMetadataAccessor.accept(input);
  }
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

  findById(id: string) {
    return workspaceAccessor.findById(id);
  }

  findInitialMessageContext(id: string) {
    return workspaceDetailReadAccessor.findInitialMessageContext(id);
  }

  findMetadataContext(id: string) {
    return workspaceMetadataAccessor.findContext(id);
  }

  findByIdWithProject(id: string) {
    return workspaceAccessor.findByIdWithProject(id);
  }

  findDetailById(id: string) {
    return workspaceDetailReadAccessor.findDetailById(id);
  }

  findWorktreeContext(id: string) {
    return workspaceDetailReadAccessor.findWorktreeContext(id);
  }

  findLinkedLinearIssueContext(id: string) {
    return workspaceDetailReadAccessor.findLinkedLinearIssueContext(id);
  }

  findPRRecoveryContext(id: string) {
    return workspaceDetailReadAccessor.findPRRecoveryContext(id);
  }

  findInitStatus(id: string) {
    return workspaceDetailReadAccessor.findInitStatus(id);
  }

  exists(id: string) {
    return workspaceAccessor.exists(id);
  }

  findProviderSelection(id: string) {
    return workspaceAccessor.findProviderSelection(id);
  }

  findFixerContext(id: string) {
    return workspaceAccessor.findFixerContext(id);
  }

  findStatusSnapshot(id: string) {
    return workspaceAccessor.findStatusSnapshot(id);
  }

  findPRContext(id: string) {
    return workspaceAccessor.findPRContext(id);
  }

  findPRState(id: string, prId?: string) {
    return workspacePrAccessor.findPRState(id, prId);
  }

  findRatchetProjection(id: string) {
    return workspaceRatchetAccessor.findSnapshotProjection(id);
  }

  findByProjectId(projectId: string) {
    return workspaceAccessor.findByProjectId(projectId);
  }

  findIssueLinksByProjectId(projectId: string) {
    return workspaceAccessor.findIssueLinksByProjectId(projectId);
  }

  findByIdsWithProject(ids: string[]) {
    return workspaceAccessor.findByIdsWithProject(ids);
  }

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
