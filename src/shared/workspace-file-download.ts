/** Streams one file the viewer can open as an attachment, at its full size. */
export const WORKSPACE_FILE_DOWNLOAD_ROUTE = '/api/workspace-file-download';

/** `path` is worktree-relative, or an absolute `/tmp` path the viewer opened. */
export function workspaceFileDownloadUrl(workspaceId: string, path: string): string {
  const query = new URLSearchParams({ workspaceId, path });
  return `${WORKSPACE_FILE_DOWNLOAD_ROUTE}?${query.toString()}`;
}
