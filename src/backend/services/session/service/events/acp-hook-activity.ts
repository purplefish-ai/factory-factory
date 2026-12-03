import { randomUUID } from 'node:crypto';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import {
  type CodexHookRun,
  formatHookDuration,
  type SessionHookActivity,
} from '@/shared/acp-protocol/runtime-observation';

const MAX_RECENT_INTERRUPTED_HOOKS = 256;
const HOOK_ACTIVITY_EXPIRY_MS = 10 * 60_000;

interface ActiveHook {
  activity: SessionHookActivity;
  turnScoped: boolean;
  expiry: ReturnType<typeof setTimeout>;
}

export class AcpHookActivity {
  private readonly active = new Map<string, Map<string, ActiveHook>>();
  // The adapter can report a terminal outcome after we settle a cancelled turn locally.
  private readonly recentlyInterrupted = new Set<string>();

  constructor(private readonly domain: SessionDomainService) {}

  observe(sessionId: string, run: CodexHookRun): void {
    const hooks = this.active.get(sessionId) ?? new Map<string, ActiveHook>();
    const { id, turnId, status, durationMs, eventName, statusMessage, startedAtMs } = run;
    const key = JSON.stringify([sessionId, turnId ?? null, id, startedAtMs]);
    const activity = { eventName, statusMessage: statusMessage || undefined, startedAtMs };
    if (status === 'running') {
      this.recentlyInterrupted.delete(key);
      const expiry =
        hooks.get(key)?.expiry ??
        setTimeout(() => {
          hooks.delete(key);
          this.publishActive(sessionId, hooks);
        }, HOOK_ACTIVITY_EXPIRY_MS).unref();
      hooks.set(key, { activity, turnScoped: turnId != null, expiry });
      this.active.set(sessionId, hooks);
    } else {
      if (this.recentlyInterrupted.has(key)) {
        return;
      }
      this.remove(hooks, key);
      const outcome = status === 'stopped' ? 'interrupted' : status;
      if (outcome !== 'completed') {
        this.recordOutcome(sessionId, activity, outcome, durationMs);
      }
    }
    this.publishActive(sessionId, hooks);
  }

  finishTurn(sessionId: string): void {
    const hooks = this.active.get(sessionId);
    if (!hooks) {
      return;
    }
    for (const [key, hook] of hooks) {
      if (hook.turnScoped) {
        this.remove(hooks, key);
      }
    }
    // A turn can finish before its hook outcome arrives. Keep reporting actual outcomes.
    this.publishActive(sessionId, hooks);
  }

  interrupt(sessionId: string): void {
    const hooks = this.active.get(sessionId);
    if (!hooks) {
      return;
    }
    this.active.delete(sessionId);
    this.domain.setActiveHook(sessionId, undefined);
    for (const [key, { activity, expiry }] of hooks) {
      clearTimeout(expiry);
      this.recentlyInterrupted.add(key);
      if (this.recentlyInterrupted.size > MAX_RECENT_INTERRUPTED_HOOKS) {
        const oldest = this.recentlyInterrupted.values().next().value;
        if (oldest !== undefined) {
          this.recentlyInterrupted.delete(oldest);
        }
      }
      this.recordOutcome(sessionId, activity, 'interrupted', Date.now() - activity.startedAtMs);
    }
  }

  private remove(hooks: Map<string, ActiveHook>, key: string): void {
    clearTimeout(hooks.get(key)?.expiry);
    hooks.delete(key);
  }

  private publishActive(sessionId: string, hooks: Map<string, ActiveHook>): void {
    if (hooks.size === 0) {
      this.active.delete(sessionId);
    }
    this.domain.setActiveHook(sessionId, hooks.values().next().value?.activity);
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
