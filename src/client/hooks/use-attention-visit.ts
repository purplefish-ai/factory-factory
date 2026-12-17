import { useEffect, useRef } from 'react';
import { z } from 'zod';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import {
  type AttentionRow,
  isTurnHandoff,
  visiblePendingRequestType,
} from '@/client/lib/workspace-attention';
import {
  findWorkspaceSessionRuntimeError,
  selectActionSession,
  selectPendingSession,
} from '@/shared/session-runtime';

// A receipt belongs to one chat's request. No message text, preview or answer
// is written to browser storage. Transcript row IDs can change on hydration.
function receipt(row: AttentionRow | undefined, chat?: string | null) {
  if (row?.kanbanColumn !== 'WAITING') {
    return null;
  }
  const sessions = row.sessionSummaries ?? [];
  const candidates = chat === undefined ? sessions : sessions.filter((s) => s.sessionId === chat);
  const code = row.statusReason?.code;
  if (visiblePendingRequestType(row)) {
    const session = selectPendingSession(candidates);
    if (!session) {
      return null;
    }
    const request = session.pendingTarget;
    return {
      owner: session.sessionId,
      id: request ? ['request', request.requestId, request.timestamp] : [code, row.waitingSince],
    };
  }
  if (isTurnHandoff(code)) {
    const session = selectActionSession(candidates);
    const action = session?.inferredAction;
    return session && action
      ? { owner: session.sessionId, id: ['action', action.turnId ?? action.timestamp] }
      : null;
  }
  // Workspace and PR statuses can require attention without a chat to read.
  const owner = code === 'SESSION_ERROR' && findWorkspaceSessionRuntimeError(sessions)?.sessionId;
  if (!owner || (chat !== undefined && chat !== owner)) {
    return null;
  }
  return { owner, id: [code, row.waitingSince] };
}

const schema = z.string();
function useReceipt(row: AttentionRow | undefined, chat?: string | null) {
  const request = receipt(row, chat);
  const key = request ? `workspace-attention-seen:${row?.id}:${request.owner}` : null;
  const [seen, setSeen] = usePersistedState(key, schema, '', { format: 'text', crossTab: true });
  return { seen, setSeen, id: request ? JSON.stringify(request.id) : null };
}

export function useUnreadAttention(row: AttentionRow) {
  const { seen, id } = useReceipt(row);
  return id !== null && seen !== id;
}

/** Consume a visit once. Live updates in an already open chat aren't new visits. */
export function useAttentionVisit(
  row: AttentionRow | undefined,
  chat: string | null,
  navigationKey: string,
  active: boolean
) {
  const { id, setSeen } = useReceipt(row, chat);
  const lastVisit = useRef<string | null>(null);
  const visit = row && active ? JSON.stringify([row.id, navigationKey, chat]) : null;
  useEffect(() => {
    if (!visit) {
      lastVisit.current = null;
      return;
    }
    if (lastVisit.current === visit) {
      return;
    }
    const record = () => {
      if (document.hidden || lastVisit.current === visit) {
        return;
      }
      lastVisit.current = visit;
      if (id) {
        setSeen(id);
      }
    };
    if (!document.hidden) {
      record();
      return;
    }
    document.addEventListener('visibilitychange', record);
    return () => document.removeEventListener('visibilitychange', record);
  }, [visit, id, setSeen]);
}
