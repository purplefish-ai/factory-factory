import { createLogger } from '@/backend/services/logger.service';
import {
  projectWorkspacePRCollection,
  workspacePrAccessor,
} from '@/backend/services/workspace/resources/workspace-pr.accessor';
import { workspaceAccessor } from '@/backend/services/workspace/resources/workspace.accessor';
import type { PRDiscoveryClaim, WorkspacePRIdentity } from '@/backend/services/workspace/types';

const logger = createLogger('workspace-pr-snapshot');

class WorkspacePrSnapshotService {
  dismissCompletedPRs(workspaceId: string, acceptedAt: Date) {
    return workspacePrAccessor.dismissCompletedPRs(workspaceId, acceptedAt);
  }
  projectCollection(prs: Awaited<ReturnType<typeof workspacePrAccessor.list>>, enabled: boolean) {
    return projectWorkspacePRCollection(prs, enabled);
  }
  async acceptMonitoredObservation(
    input: Parameters<typeof workspacePrAccessor.acceptMonitoredObservation>[0]
  ) {
    const result = await workspacePrAccessor.acceptMonitoredObservation(input);
    const unreadable = 'unreadable' in result ? result.unreadable : undefined;
    if (unreadable && (unreadable.baseline || unreadable.eventIds.length)) {
      logger.warn('Stored PR monitoring data could not be read and was ignored', {
        ...input.target,
        baseline: unreadable.baseline,
        eventIds: unreadable.eventIds,
      });
    }
    return result;
  }
  list(workspaceId: string) {
    return workspacePrAccessor.list(workspaceId);
  }
  listLinkedPage(workspaceId: string, page: { cursor?: string; limit: number }) {
    return workspacePrAccessor.listLinkedPage(workspaceId, page);
  }
  findPRAssociationsByUrl(workspaceId: string, urls: readonly string[]) {
    return workspacePrAccessor.findPRAssociationsByUrl(workspaceId, urls);
  }
  find(target: WorkspacePRIdentity) {
    return workspacePrAccessor.findByIdentity(target);
  }
  attach(workspaceId: string, url: string) {
    return workspacePrAccessor.attach(workspaceId, url);
  }
  attachToolDiscoveredPR(
    workspaceId: string,
    workingDir: string,
    url: string,
    isCurrent?: () => boolean
  ) {
    return workspacePrAccessor.attachToolDiscoveredPR(workspaceId, workingDir, url, isCurrent);
  }
  detach(target: WorkspacePRIdentity) {
    return workspaceAccessor.detachPR(target);
  }
  attachDiscoveredPRsIfClaimMatches(workspaceId: string, claim: PRDiscoveryClaim, urls: string[]) {
    return workspacePrAccessor.attachDiscoveredPRsIfClaimMatches(workspaceId, claim, urls);
  }

  attachDiscoveredPRIfClaimMatches(
    workspaceId: string,
    prUrl: string,
    claim: PRDiscoveryClaim,
    prUpdatedAt: Date
  ): Promise<boolean> {
    return workspacePrAccessor.attachDiscoveredPRIfClaimMatches(
      workspaceId,
      prUrl,
      claim,
      prUpdatedAt
    );
  }
}

export const workspacePrSnapshotService = new WorkspacePrSnapshotService();
