import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { getAcpWorkState } from '@/backend/services/session/service/events/session-work-state';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { SessionRuntimeState } from '@/shared/session-runtime';

/** Why a live session may not be suspended now; checked again under the stop reservation. */
export type IdleSuspensionBlocker =
  | 'not_running'
  | 'no_pid'
  | 'starting'
  | 'stopping'
  | 'error'
  | 'prompt_in_flight'
  | 'pending_request'
  | 'queued_messages'
  | 'dispatch_pending'
  | 'background_work'
  | 'event_owned';

export type IdleSuspensionCheck =
  | {
      sessionId: string;
      eligible: true;
      /** Time since the session last showed activity. */
      idleMs: number;
      /** A runtime started only to browse subagents; nobody prompts it. */
      browseOnly: boolean;
      /** The adapter, which leads the process group a stop takes down. */
      pid: number;
    }
  | { sessionId: string; eligible: false; reason: IdleSuspensionBlocker };

function hasBackgroundWork(handle: Parameters<typeof getAcpWorkState>[0]): boolean {
  const work = getAcpWorkState(handle).work;
  return Boolean(
    work && (work.backgroundTasks.length > 0 || work.runningSubagents > 0 || work.activeGoals > 0)
  );
}

type DomainEvents = Pick<SessionDomainService, 'on' | 'getAllPendingRequests' | 'getQueueLength'>;

export interface SessionIdleActivityDependencies {
  runtimeManager: Pick<
    AcpRuntimeManager,
    | 'getAllActiveProcesses'
    | 'getBrowseClient'
    | 'isBrowseOnlySession'
    | 'isStopInProgress'
    | 'hasClientCreationOperation'
    | 'isSessionPromptInFlight'
  >;
  domain: DomainEvents;
  getRuntimeSnapshot: (sessionId: string) => SessionRuntimeState;
  isEventOwned: (sessionId: string) => Promise<boolean>;
  now?: () => number;
}

/**
 * When each live session last showed activity, and whether it could be
 * suspended now. Activity is any runtime change (a prompt starting or ending,
 * background work changing, a hook running), a pending request opening or
 * closing, or a committed user message. Background tasks of every kind,
 * shells included, block suspension: stopping the adapter takes them down.
 */
export class SessionIdleActivity {
  private readonly lastActiveAt = new Map<string, number>();
  private readonly now: () => number;
  /** Bound after dispatch is built; until then nothing is quiet enough to suspend. */
  private hasDispatchWork: (sessionId: string) => boolean = () => true;

  constructor(private readonly dependencies: SessionIdleActivityDependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  /** Subscribe to the domain's activity events; call once from composition. */
  attach(): void {
    const touch = ({ sessionId }: { sessionId: string }) => this.touch(sessionId);
    this.dependencies.domain.on('runtime_changed', touch);
    this.dependencies.domain.on('pending_request_changed', touch);
    this.dependencies.domain.on('user_message_committed', touch);
    this.dependencies.domain.on('hook_activity_changed', touch);
  }

  configureDispatch(hasDispatchWork: (sessionId: string) => boolean): void {
    this.hasDispatchWork = hasDispatchWork;
  }

  /**
   * The synchronous part of the check, for the same tick as the stop
   * reservation: nothing can start between this and the reservation, and work
   * that started earlier shows here (the prompt slot, the queue including a
   * batch being dispatched, a dispatch claim, steer or retry, a request, a
   * background task, a chat runtime not idle). Event ownership is fixed when
   * a session is created, so the async check covers it. The reservation
   * fences anything later.
   */
  isQuiescentNow(sessionId: string): boolean {
    const { runtimeManager, domain } = this.dependencies;
    const handle = runtimeManager.getBrowseClient(sessionId);
    const browseOnly = runtimeManager.isBrowseOnlySession(sessionId);
    return (
      handle !== undefined &&
      (browseOnly || this.dependencies.getRuntimeSnapshot(sessionId).phase === 'idle') &&
      !runtimeManager.isStopInProgress(sessionId) &&
      !runtimeManager.hasClientCreationOperation(sessionId) &&
      !runtimeManager.isSessionPromptInFlight(sessionId) &&
      !domain.getAllPendingRequests().has(sessionId) &&
      domain.getQueueLength(sessionId, { includeDispatching: true }) === 0 &&
      !this.hasDispatchWork(sessionId) &&
      !hasBackgroundWork(handle)
    );
  }

  touch(sessionId: string): void {
    this.lastActiveAt.set(sessionId, this.now());
  }

  forget(sessionId: string): void {
    this.lastActiveAt.delete(sessionId);
  }

  /** One result per installed runtime whose process is running. */
  async checkLiveSessions(signal?: AbortSignal): Promise<IdleSuspensionCheck[]> {
    const live = this.dependencies.runtimeManager
      .getAllActiveProcesses()
      .filter((process) => process.isRunning);
    const pending = this.dependencies.domain.getAllPendingRequests();
    const checks: IdleSuspensionCheck[] = [];
    for (const { sessionId, pid } of live) {
      if (signal?.aborted) {
        break;
      }
      checks.push(await this.check(sessionId, pid, pending));
    }
    return checks;
  }

  /** The same check for one session, to repeat under the stop reservation. */
  checkSession(sessionId: string): Promise<IdleSuspensionCheck> {
    const process = this.dependencies.runtimeManager
      .getAllActiveProcesses()
      .find((candidate) => candidate.sessionId === sessionId && candidate.isRunning);
    if (!process) {
      return Promise.resolve({ sessionId, eligible: false, reason: 'not_running' });
    }
    return this.check(sessionId, process.pid, this.dependencies.domain.getAllPendingRequests());
  }

  private async check(
    sessionId: string,
    pid: number | undefined,
    pending: ReadonlyMap<string, unknown>
  ): Promise<IdleSuspensionCheck> {
    const blocked = (reason: IdleSuspensionBlocker): IdleSuspensionCheck => ({
      sessionId,
      eligible: false,
      reason,
    });
    const { runtimeManager, domain } = this.dependencies;
    if (pid === undefined) {
      return blocked('no_pid');
    }
    if (runtimeManager.isStopInProgress(sessionId)) {
      return blocked('stopping');
    }
    const handle = runtimeManager.getBrowseClient(sessionId);
    if (!handle || runtimeManager.hasClientCreationOperation(sessionId)) {
      return blocked('starting');
    }
    const browseOnly = runtimeManager.isBrowseOnlySession(sessionId);
    if (!browseOnly) {
      const phase = this.dependencies.getRuntimeSnapshot(sessionId).phase;
      if (phase === 'starting' || phase === 'loading') {
        return blocked('starting');
      }
      if (phase === 'stopping') {
        return blocked('stopping');
      }
      if (phase === 'error') {
        return blocked('error');
      }
    }
    if (runtimeManager.isSessionPromptInFlight(sessionId)) {
      return blocked('prompt_in_flight');
    }
    if (pending.has(sessionId)) {
      return blocked('pending_request');
    }
    if (domain.getQueueLength(sessionId, { includeDispatching: true }) > 0) {
      return blocked('queued_messages');
    }
    if (this.hasDispatchWork(sessionId)) {
      return blocked('dispatch_pending');
    }
    if (hasBackgroundWork(handle)) {
      return blocked('background_work');
    }
    if (await this.dependencies.isEventOwned(sessionId)) {
      return blocked('event_owned');
    }
    const lastActiveAt = this.lastActiveAt.get(sessionId);
    if (lastActiveAt === undefined) {
      // First seen idle: start its clock now rather than guess how long it was.
      this.touch(sessionId);
    }
    return {
      sessionId,
      eligible: true,
      idleMs: lastActiveAt === undefined ? 0 : Math.max(0, this.now() - lastActiveAt),
      browseOnly,
      pid,
    };
  }
}
