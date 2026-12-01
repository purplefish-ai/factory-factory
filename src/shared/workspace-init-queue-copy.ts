/** Wording for a provisioning queue position: the number of initializations ahead. */

/** "next" or "3 ahead", as in "Waiting to set up (3 ahead)". */
export function formatQueuePositionShort(position: number): string {
  return position === 0 ? 'next' : `${position} ahead`;
}

/** "1 workspace is" or "3 workspaces are", to be followed by "ahead of …". */
export function countWorkspacesAhead(position: number): string {
  return `${position} ${position === 1 ? 'workspace is' : 'workspaces are'}`;
}
