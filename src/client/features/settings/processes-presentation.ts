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

/** The most agent sessions any one workspace has; 0 with none. */
export function highestSessionsPerWorkspace(agents: ReadonlyArray<{ workspaceId: string }>) {
  const counts = new Map<string, number>();
  for (const { workspaceId } of agents) {
    counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

/** A session that has ended has nothing left to stop. */
export function canStopSession(status: string): boolean {
  return status !== 'COMPLETED' && status !== 'FAILED';
}
