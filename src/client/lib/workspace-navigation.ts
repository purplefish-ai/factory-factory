import {
  findWorkspaceSessionRuntimeError,
  selectActionSession,
  selectPendingSession,
} from '@/shared/session-runtime';
import { getProjectSectionPath } from './project-navigation';
import { type AttentionRow, isTurnHandoff, visiblePendingRequestType } from './workspace-attention';

// Workspace rows share their URLs with explicit reply links. Only ordinary
// in-app switches prefer the chat's saved position over the inferred reply.
export const WORKSPACE_SWITCH_STATE = 'workspace-switch';

export interface WorkspaceTarget {
  workspaceId: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
}

export function getWorkspaceTarget(workspace: AttentionRow): WorkspaceTarget {
  const { id: workspaceId, sessionSummaries } = workspace;
  if (workspace.kanbanColumn === 'WAITING') {
    if (visiblePendingRequestType(workspace)) {
      const session = selectPendingSession(sessionSummaries ?? []);
      if (session) {
        return {
          workspaceId,
          sessionId: session.sessionId,
          requestId: session.pendingTarget?.requestId,
        };
      }
    }
    if (workspace.statusReason?.code === 'SESSION_ERROR') {
      return {
        workspaceId,
        sessionId: findWorkspaceSessionRuntimeError(sessionSummaries)?.sessionId,
      };
    }
    if (isTurnHandoff(workspace.statusReason?.code)) {
      const session = selectActionSession(sessionSummaries ?? []);
      return {
        workspaceId,
        sessionId: session?.sessionId,
        messageId: session?.inferredAction?.sourceMessageId,
      };
    }
  }
  return { workspaceId };
}

export function workspaceTargetPath(
  slug: string,
  { workspaceId, sessionId, requestId, messageId }: WorkspaceTarget
) {
  const path = `${getProjectSectionPath(slug, 'workspaces')}/${encodeURIComponent(workspaceId)}`;
  if (!sessionId) {
    return path;
  }
  const query = new URLSearchParams({ session: sessionId });
  if (requestId) {
    query.set('request', requestId);
  } else if (messageId) {
    query.set('message', messageId);
  }
  return `${path}?${query}`;
}

export function getWorkspacePath(slug: string, workspace: AttentionRow) {
  return workspaceTargetPath(slug, getWorkspaceTarget(workspace));
}
