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

/** A session that has ended has nothing left to stop. */
export function canStopSession(status: string): boolean {
  return status !== 'COMPLETED' && status !== 'FAILED';
}
