import type { SessionFacts } from '@/backend/services/tool-audit';

type SessionRead = (sessionId: string) => Promise<{ model: string; workflow: string } | null>;

/**
 * What the audit log knows about a session beyond the tool event: its model and
 * its workflow ("explore", "implement", an adversarial review, ...), which stands
 * in for the session origin. The permission preset, project and branch are not on
 * the session row, so they stay empty; the record carries the workspace ID and
 * working directory, which identify them.
 */
export function createToolAuditSessionFacts(read: SessionRead) {
  return async (sessionId: string): Promise<SessionFacts | undefined> => {
    const session = await read(sessionId);
    return session ? { model: session.model, origin: session.workflow } : undefined;
  };
}
