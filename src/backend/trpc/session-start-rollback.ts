import { SessionStatus } from '@/shared/core';
import type { Context } from './trpc';

async function rollbackCreatedSession(
  sessionId: string,
  sessionDataService: Context['appContext']['services']['sessionDataService'],
  sessionDomainService: Context['appContext']['services']['sessionDomainService']
) {
  sessionDomainService.clearSession(sessionId);

  try {
    await sessionDataService.deleteAgentSession(sessionId);
  } catch {
    try {
      await sessionDataService.updateAgentSession(sessionId, {
        status: SessionStatus.FAILED,
        providerProcessPid: null,
        providerMetadata: {
          rollbackReason: 'startup_failed_after_create',
        },
      });
    } catch {
      // Preserve the startup error even if rollback cleanup cannot repair the row.
    }
  }
}

export async function startFreshAgentSession(
  ctx: Context,
  sessionId: string,
  start: () => Promise<unknown>,
  rollback?: () => Promise<void>
) {
  const { sessionDataService, sessionLifecycleService, sessionDomainService } =
    ctx.appContext.services;
  try {
    await start();
  } catch (error) {
    try {
      await sessionLifecycleService.stopSession(sessionId, {
        cleanupTransientRatchetSession: false,
        recordLifecycleEvent: false,
      });
    } catch {
      // Preserve the startup error even if best-effort stop also failed.
    }
    if (rollback) {
      sessionDomainService.clearSession(sessionId);
      try {
        await rollback();
      } catch {
        // Preserve the startup error if rollback cannot repair the reservation.
      }
    } else {
      await rollbackCreatedSession(sessionId, sessionDataService, sessionDomainService);
    }
    throw error;
  }
}
