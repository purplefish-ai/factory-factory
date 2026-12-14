import {
  findWorkspaceSessionRuntimeError,
  selectActionSession,
  selectPendingSession,
} from '@/shared/session-runtime';
import type { WorkspaceSummary } from '@/shared/workspace-summary';
import { getProjectSectionPath } from './project-navigation';
import { visiblePendingRequestType } from './workspace-attention';

type WorkspaceRow = Pick<
  WorkspaceSummary<string | Date>,
  'id' | 'createdAt' | 'kanbanColumn' | 'statusReason' | 'pendingRequestType'
> &
  Partial<Pick<WorkspaceSummary, 'sessionSummaries'>>;

export interface WorkspaceTarget {
  workspaceId: string;
  sessionId?: string;
  requestId?: string;
  messageId?: string;
}

export function getWorkspaceTarget(workspace: WorkspaceRow): WorkspaceTarget {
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
    if (workspace.statusReason?.code === 'TURN_ACTION') {
      const session = selectActionSession(sessionSummaries ?? []);
      return {
        workspaceId,
        sessionId: session?.sessionId,
        messageId: session?.inferredAction?.sourceMessageId,
      };
    }
    if (workspace.statusReason?.code === 'SESSION_ERROR') {
      return {
        workspaceId,
        sessionId: findWorkspaceSessionRuntimeError(sessionSummaries)?.sessionId,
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

export function getWorkspacePath(slug: string, workspace: WorkspaceRow) {
  return workspaceTargetPath(slug, getWorkspaceTarget(workspace));
}
