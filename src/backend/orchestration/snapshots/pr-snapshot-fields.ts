import type { SnapshotUpdateInput, workspaceDataService } from '@/backend/services/workspace';

type RatchetProjection = NonNullable<
  Awaited<ReturnType<typeof workspaceDataService.findRatchetProjection>>
>;

export function projectPRSnapshotFields(
  workspace: Omit<RatchetProjection, 'prCollectionRevision'> & { prCollectionRevision?: number }
) {
  return {
    prs: workspace.prs,
    prCollectionRevision: workspace.prCollectionRevision,
    prSummary: workspace.prSummary,
    prUrl: workspace.prUrl,
    prNumber: workspace.prNumber,
    prState: workspace.prState,
    prCiStatus: workspace.prCiStatus,
    prUpdatedAt: workspace.prUpdatedAt?.toISOString() ?? null,
    ratchetEnabled: workspace.ratchetEnabled,
    ratchetState: workspace.ratchetState,
    prMonitoring: workspace.prMonitoring,
    hasMergeConflict: workspace.prHasMergeConflict,
  } satisfies SnapshotUpdateInput;
}
