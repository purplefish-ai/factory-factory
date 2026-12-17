import { isProcessRunning } from '@/backend/lib/process-liveness';
import { terminalSessionAccessor as sessionStore } from '@/backend/services/terminal/resources/terminal-session.accessor';
import { SessionStatus } from '@/shared/core';
import type { TerminalSession } from '@prisma-gen/client';

export type { TerminalSession } from '@prisma-gen/client';

export const terminalSessionService = {
  findSession: (id: string) => sessionStore.findById(id),
  findWorkspaceSessions: (
    workspaceId: string,
    filters?: { status?: SessionStatus; limit?: number }
  ) => sessionStore.findByWorkspaceId(workspaceId, filters),
  registerSession: (
    data: { workspaceId: string; name?: string; pid?: number },
    assertCurrent?: () => void
  ) => sessionStore.create(data, assertCurrent),
  removeCapturedSession: (id: string, pid: number) => sessionStore.deleteIfPidMatches(id, pid),
  removeSession: (id: string) => sessionStore.delete(id),
  listPidBackedSessions: () => sessionStore.findWithPid(),
  releaseSessionPid: (workspaceId: string, name: string, expectedPid?: number) =>
    sessionStore.clearPid(workspaceId, name, expectedPid),

  renameSession(id: string, name: string): Promise<TerminalSession> {
    return sessionStore.update(id, { name });
  },

  async recoverOrphanedSessions(): Promise<number> {
    const sessions = await sessionStore.findWithPid();
    let recovered = 0;

    for (const session of sessions) {
      if (!session.pid || (await isProcessRunning(session.pid))) {
        continue;
      }

      await sessionStore.update(session.id, {
        status: SessionStatus.IDLE,
        pid: null,
      });
      recovered += 1;
    }

    return recovered;
  },
};
