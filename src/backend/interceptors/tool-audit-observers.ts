/**
 * Tool audit observers.
 *
 * A second, deliberately separate list from `interceptorRegistry`. Interceptors
 * trigger workspace side effects and skip events that lack a workspace; an audit
 * must see every tool call, including a session with no workspace context, a
 * call whose input arrives after it starts, and a call that is denied or fails.
 *
 * The list is empty unless something registers, so with no observer the event
 * processor does no audit work at all (see `has`). Observers run synchronously
 * and must only enqueue: they may not await, touch disk or use the network.
 */

import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('tool-audit-observers');

/**
 * `intent`: the input is first known. `completed`: the tool reported a result.
 * `orphaned`: ended locally with no terminal status. `permission`: a permission
 * request for the call was resolved.
 */
export type ToolAuditPhase = 'intent' | 'completed' | 'orphaned' | 'permission';

export interface ToolAuditContext {
  sessionId: string;
  timestamp: Date;
  /** Absent when the session has no registered workspace context. */
  workspaceId?: string;
  workingDir?: string;
  provider?: 'CLAUDE' | 'CODEX';
  /** Set when a native sub-agent of the session ran the tool. */
  subagentId?: string;
}

/**
 * Outcome of a tool call. It never carries output: `errorText` is set only when
 * the call failed, and is the raw error message for the consumer to bound and
 * redact.
 */
export interface ToolAuditResult {
  isError: boolean;
  /** Last ACP status the provider reported, for example `failed`. */
  status?: string;
  exitCode?: number | null;
  signal?: string | null;
  errorText?: string;
}

/**
 * How a permission request ended. `decidedBy` is `automatic` for a preset or
 * fail-closed rule and for a cancellation, which no person chose.
 */
export interface ToolAuditPermission {
  decision: 'allowed' | 'denied' | 'cancelled';
  decidedBy: 'user' | 'automatic';
}

export interface ToolAuditEvent {
  phase: ToolAuditPhase;
  toolUseId: string;
  toolName: string;
  /** ACP tool kind, a provider-neutral category such as `execute` or `edit`. */
  kind?: string;
  input: Record<string, unknown>;
  /** Present for `completed` and `orphaned`. */
  result?: ToolAuditResult;
  /** Present for `permission`. */
  permission?: ToolAuditPermission;
  context: ToolAuditContext;
}

export interface ToolAuditObserver {
  /** Unique name, used for logging and to replace or remove the observer. */
  readonly name: string;
  observe(event: ToolAuditEvent): void;
}

let observers: readonly ToolAuditObserver[] = [];

/**
 * An object of functions over module state, not a class instance, so tests
 * replace it by registering an observer rather than by mocking the module.
 */
export const toolAuditObservers = {
  register(observer: ToolAuditObserver): void {
    if (observers.some((existing) => existing.name === observer.name)) {
      logger.debug('Skipping duplicate tool audit observer', { name: observer.name });
      return;
    }
    observers = [...observers, observer];
  },

  unregister(name: string): void {
    observers = observers.filter((observer) => observer.name !== name);
  },

  /** Callers check this before building an event, so an unused audit costs a length check. */
  has(): boolean {
    return observers.length > 0;
  },

  emit(event: ToolAuditEvent): void {
    for (const observer of observers) {
      try {
        observer.observe(event);
      } catch (error) {
        logger.error('Tool audit observer error', {
          observer: observer.name,
          phase: event.phase,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  },
};
