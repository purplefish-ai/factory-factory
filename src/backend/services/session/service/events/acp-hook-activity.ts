import { randomUUID } from 'node:crypto';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import {
  type CodexHookRun,
  formatHookDuration,
  type SessionHookActivity,
} from '@/shared/acp-protocol/runtime-observation';

const MAX_RECENT_INTERRUPTED_HOOKS = 256;

export class AcpHookActivity {
  private readonly active = new Map<string, Map<string, SessionHookActivity>>();
  // The adapter can report a terminal outcome after we settle a cancelled turn locally.
  private readonly recentlyInterrupted = new Set<string>();

  constructor(private readonly domain: SessionDomainService) {}

  observe(sessionId: string, run: CodexHookRun): void {
    const hooks = this.active.get(sessionId) ?? new Map<string, SessionHookActivity>();
    const { id, turnId, status, durationMs, eventName, statusMessage, startedAtMs } = run;
    const key = JSON.stringify([sessionId, turnId ?? null, id, startedAtMs]);
    const hook = { eventName, statusMessage: statusMessage || undefined, startedAtMs };
    if (status === 'running') {
      this.recentlyInterrupted.delete(key);
      hooks.set(key, hook);
      this.active.set(sessionId, hooks);
    } else {
      if (this.recentlyInterrupted.has(key)) {
        return;
      }
      hooks.delete(key);
      if (hooks.size === 0) {
        this.active.delete(sessionId);
      }
      const outcome = status === 'stopped' ? 'interrupted' : status;
      if (outcome !== 'completed') {
        this.recordOutcome(sessionId, hook, outcome, durationMs);
      }
    }
    this.domain.setActiveHook(sessionId, hooks.values().next().value);
  }

  interrupt(sessionId: string): void {
    const hooks = this.active.get(sessionId);
    if (!hooks) {
      return;
    }
    this.active.delete(sessionId);
    this.domain.setActiveHook(sessionId, undefined);
    for (const [key, hook] of hooks) {
      this.recentlyInterrupted.add(key);
      if (this.recentlyInterrupted.size > MAX_RECENT_INTERRUPTED_HOOKS) {
        const oldest = this.recentlyInterrupted.values().next().value;
        if (oldest !== undefined) {
          this.recentlyInterrupted.delete(oldest);
        }
      }
      this.recordOutcome(sessionId, hook, 'interrupted', Date.now() - hook.startedAtMs);
    }
  }

  private recordOutcome(
    sessionId: string,
    hook: SessionHookActivity,
    outcome: 'failed' | 'blocked' | 'interrupted',
    durationMs?: number | null
  ): void {
    const details = [hook.statusMessage, durationMs == null ? null : formatHookDuration(durationMs)]
      .filter(Boolean)
      .join(' · ');
    this.domain.upsertProviderNotice(sessionId, {
      type: 'session_notice',
      notice: {
        id: `hook:${randomUUID()}`,
        revision: 1,
        provider: 'CODEX',
        severity: 'warning',
        title: `${hook.eventName} hook ${outcome}`,
        ...(details ? { details } : {}),
      },
    });
  }
}
