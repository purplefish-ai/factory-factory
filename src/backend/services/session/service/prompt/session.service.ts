import { type ConcurrencyLimit, createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import { WorkspaceInitFenceError } from '@/backend/lib/workspace-init-fence-error';
import { createLogger } from '@/backend/services/logger.service';
import { type AcpRuntimeManager, PromptTimeoutError } from '@/backend/services/session/service/acp';
import type { AcpPromptGuard } from '@/backend/services/session/service/acp/acp-runtime-manager';
import type { AcpSteeringOptions } from '@/backend/services/session/service/acp/acp-steering';
import type { SessionLifecycleWorkspaceBridge } from '@/backend/services/session/service/bridges';
import { schedulePRDiscovery } from '@/backend/services/session/service/delivery/session-pr-discovery.service';
import { SessionPromptNotSentError } from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import {
  isTurnAlreadyInProgressError,
  toErrorMessage,
  toProviderFailureChatMessage,
} from '@/backend/services/session/service/errors/session.error-message';
import { withEventEvidenceDeadline } from '@/backend/services/session/service/event-agent/event-evidence-deadline';
import type {
  EventSessionAuthority,
  EventInitialPermit,
} from '@/backend/services/session/service/event-agent/event-session-authority';
import type { AcpEventProcessor } from '@/backend/services/session/service/events/acp-event-processor';
import { getAcpWorkState } from '@/backend/services/session/service/events/session-work-state';
import type { EventOwnedWork } from '@/backend/services/session/service/lifecycle/event-owned-work';
import type { SessionLifecycleEventService } from '@/backend/services/session/service/lifecycle/session-lifecycle-event.service';
import type { SessionLifecycleGate } from '@/backend/services/session/service/lifecycle/session-lifecycle-gate';
import type { SessionPromptTurnCompletionService } from '@/backend/services/session/service/lifecycle/session.prompt-turn-completion.service';
import type { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import { SessionRuntimeMachine } from '@/backend/services/session/service/store/session-runtime-machine';
import { userSettingsService } from '@/backend/services/settings';
import type { AgentContentItem } from '@/shared/acp-protocol';
import type { ContentBlock } from '@/shared/acp-protocol/sdk-types';
import type {
  ActivityTurnOutcome,
  PromptProvenance,
  TurnIntervention,
} from '@/shared/activity-ledger';
import { SessionLifecycleEventKind, SessionLifecycleEventReason } from '@/shared/core';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { turnLimitMs, turnLimitMessage } from '@/shared/turn-limit';

const logger = createLogger('session');

/**
 * What the session capsule needs from the activity ledger. The ledger lives in its own
 * capsule and is handed in through the domain bridges; every call is best effort.
 */
export interface SessionActivityPort {
  beginTurn(input: {
    sessionId: string;
    workspaceId: string | undefined;
    provenance: PromptProvenance;
  }): object | null;
  recordSteered(input: {
    sessionId: string;
    workspaceId: string | undefined;
    provenance: PromptProvenance;
  }): void;
  noteIntervention(sessionId: string, intervention: TurnIntervention): void;
  endTurn(turn: object | null, outcome: ActivityTurnOutcome): void;
  abandonTurn(turn: object | null): void;
}

function turnOutcomeForStopReason(stopReason: string): ActivityTurnOutcome {
  return stopReason === 'cancelled' ? 'INTERRUPTED' : 'COMPLETED';
}

function turnOutcomeForError(error: unknown): ActivityTurnOutcome {
  if (error instanceof PromptTimeoutError) {
    return 'TIMED_OUT';
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return 'INTERRUPTED';
  }
  return 'FAILED';
}

function providerLimitMessage(stopReason: string): string | undefined {
  switch (stopReason) {
    case 'max_tokens':
      return 'The agent reached the token limit. Ask it to continue.';
    case 'max_turn_requests':
      return 'The agent reached the request limit for this turn. Ask it to continue.';
    default:
      return undefined;
  }
}

export type SessionServiceDependencies = {
  eventAuthority?: EventSessionAuthority;
  ownedWork?: EventOwnedWork;
  runtimeManager: AcpRuntimeManager;
  sessionDomainService: SessionDomainService;
  acpEventProcessor: AcpEventProcessor;
  promptTurnCompletionService: SessionPromptTurnCompletionService;
  lifecycleEventService: Pick<SessionLifecycleEventService, 'record'>;
  lifecycleGate: Pick<
    SessionLifecycleGate,
    'getGeneration' | 'isGenerationCurrent' | 'isSessionStopping'
  >;
};

export class SessionService {
  private readonly eventAuthority?: EventSessionAuthority;
  private readonly ownedWork?: EventOwnedWork;
  private readonly runtimeManager: AcpRuntimeManager;
  private readonly sessionDomainService: SessionDomainService;
  private readonly acpEventProcessor: AcpEventProcessor;
  private readonly promptTurnCompletionService: SessionPromptTurnCompletionService;
  private readonly lifecycleEventService: Pick<SessionLifecycleEventService, 'record'>;
  private readonly lifecycleGate: Pick<
    SessionLifecycleGate,
    'getGeneration' | 'isGenerationCurrent' | 'isSessionStopping'
  >;
  private readonly acpPromptLimiters = new Map<string, ConcurrencyLimit>();
  /** Cross-domain bridge for workspace activity (injected by orchestration layer) */
  private workspaceBridge: SessionLifecycleWorkspaceBridge | null = null;
  private activity: SessionActivityPort | null = null;

  constructor(options: SessionServiceDependencies) {
    this.eventAuthority = options.eventAuthority;
    this.ownedWork = options.ownedWork;
    this.runtimeManager = options.runtimeManager;
    this.sessionDomainService = options.sessionDomainService;
    this.acpEventProcessor = options.acpEventProcessor;
    this.promptTurnCompletionService = options.promptTurnCompletionService;
    this.lifecycleEventService = options.lifecycleEventService;
    this.lifecycleGate = options.lifecycleGate;
  }

  /**
   * Configure the workspace activity bridge used while ACP prompts are running.
   */
  configure(bridges: {
    workspace: SessionLifecycleWorkspaceBridge;
    activity?: SessionActivityPort;
  }): void {
    this.workspaceBridge = bridges.workspace;
    this.activity = bridges.activity ?? null;
  }

  /** Runs a ledger call without letting it slow down or fail prompt delivery. */
  private recordActivity(record: (activity: SessionActivityPort) => void): void {
    try {
      if (this.activity) {
        record(this.activity);
      }
    } catch (error) {
      logger.debug('Activity ledger call failed', { error: toErrorMessage(error) });
    }
  }

  async steerSessionMessage(
    sessionId: string,
    content: string | AgentContentItem[],
    provenance: PromptProvenance,
    options?: AcpSteeringOptions
  ): Promise<{ outcome: 'injected' | 'promptRequired' }> {
    const generation = this.lifecycleGate.getGeneration(sessionId);
    if (this.eventAuthority) {
      await this.eventAuthority.assertOrdinary(sessionId);
    }
    this.assertPromptGeneration(sessionId, generation);
    const client = this.runtimeManager.getClient(sessionId);
    const prompt =
      typeof content === 'string'
        ? [{ type: 'text' as const, text: content }]
        : this.toContentBlocks(content, client?.supportsImages() ?? false);
    const steering = options?.observePrompt
      ? { ...options, lifecycleGeneration: generation }
      : options;
    const result = await this.runtimeManager.steerSession(
      sessionId,
      prompt,
      ...(steering ? [steering] : [])
    );
    if (result.outcome === 'injected') {
      const workspaceId = this.acpEventProcessor.getWorkspaceId(sessionId);
      this.recordActivity((activity) =>
        activity.recordSteered({ sessionId, workspaceId, provenance })
      );
    }
    return result;
  }

  async sendSessionMessage(
    sessionId: string,
    content: string | AgentContentItem[],
    provenance: PromptProvenance,
    guard?: AcpPromptGuard
  ): Promise<void> {
    const generation = this.lifecycleGate.getGeneration(sessionId);
    if (this.eventAuthority) {
      await this.eventAuthority.assertOrdinary(sessionId);
    }
    this.assertPromptGeneration(sessionId, generation);
    const acpClient = this.runtimeManager.getClient(sessionId);
    if (acpClient) {
      const prompt: ContentBlock[] =
        typeof content === 'string'
          ? [{ type: 'text', text: content }]
          : this.toContentBlocks(content, acpClient.supportsImages());
      return this.sendAcpMessage(sessionId, prompt, generation, provenance, guard)
        .then(() => undefined)
        .catch((error) => {
          if (error instanceof SessionPromptNotSentError) {
            throw error;
          }
          const errorMessage = toErrorMessage(error);
          if (
            this.lifecycleGate.isSessionStopping(sessionId) ||
            !this.lifecycleGate.isGenerationCurrent(sessionId, generation)
          ) {
            logger.debug('ACP prompt interrupted by session stop', { sessionId });
          } else if (isTurnAlreadyInProgressError(error)) {
            logger.debug('ACP prompt deferred because a turn is already in progress', {
              sessionId,
              error: errorMessage,
            });
          } else {
            logger.error('ACP prompt failed', {
              sessionId,
              error: errorMessage,
            });
          }
          throw error;
        });
    }

    const error = new Error(`No ACP client found for sendSessionMessage: ${sessionId}`);
    logger.warn('No ACP client found for sendSessionMessage', { sessionId });
    return Promise.reject(error);
  }

  /**
   * Convert internal AgentContentItem[] to ACP ContentBlock[].
   */
  private toContentBlocks(content: AgentContentItem[], supportsImages: boolean): ContentBlock[] {
    const blocks: ContentBlock[] = [];
    for (const item of content) {
      switch (item.type) {
        case 'text':
          blocks.push({ type: 'text', text: item.text });
          break;
        case 'thinking':
          blocks.push({ type: 'text', text: item.thinking });
          break;
        case 'image':
          // References exist only on the wire to browsers; prompts carry bytes.
          if (item.source.type !== 'base64') {
            blocks.push({ type: 'text', text: '[Image: unavailable]' });
          } else if (supportsImages) {
            blocks.push({
              type: 'image',
              data: item.source.data,
              mimeType: item.source.media_type,
            });
          } else {
            blocks.push({ type: 'text', text: '[Image: not supported by this provider]' });
          }
          break;
        case 'tool_result':
          if (typeof item.content === 'string') {
            blocks.push({ type: 'text', text: item.content });
          } else {
            blocks.push({ type: 'text', text: JSON.stringify(item.content) });
          }
          break;
        default:
          break;
      }
    }
    return blocks;
  }

  /**
   * Send a message via ACP runtime. Returns the stop reason from the prompt response.
   * The prompt() call blocks until the turn completes; streaming events arrive
   * concurrently via the AcpClientHandler.sessionUpdate callback.
   */
  private sendAcpMessage(
    sessionId: string,
    prompt: ContentBlock[],
    generation: number,
    provenance: PromptProvenance,
    guard?: AcpPromptGuard
  ): Promise<string> {
    return this.withSerializedAcpPrompt(sessionId, async () => {
      if (this.eventAuthority) {
        await this.eventAuthority.assertOrdinary(sessionId);
      }
      this.assertPromptGeneration(sessionId, generation);
      if (guard) {
        await guard.check();
        guard.assertCurrent?.();
      }
      return this.executeAcpMessage(sessionId, prompt, provenance, undefined, guard);
    });
  }

  private assertPromptGeneration(sessionId: string, generation: number): void {
    if (
      !this.lifecycleGate.isGenerationCurrent(sessionId, generation) ||
      this.lifecycleGate.isSessionStopping(sessionId)
    ) {
      throw new DOMException('Session lifecycle changed before prompt dispatch', 'AbortError');
    }
  }

  async sendInitialSessionMessage(
    sessionId: string,
    text: string,
    permit: EventInitialPermit,
    provenance: PromptProvenance
  ): Promise<void> {
    if (!this.eventAuthority || permit.attempt.sessionId !== sessionId) {
      throw new Error('Initial authority missing');
    }
    const generation = this.lifecycleGate.getGeneration(sessionId);
    await this.withSerializedAcpPrompt(sessionId, async () => {
      await this.eventAuthority?.assertStartup(sessionId, permit);
      if (
        !this.lifecycleGate.isGenerationCurrent(sessionId, generation) ||
        this.lifecycleGate.isSessionStopping(sessionId)
      ) {
        throw new Error('Initial session lifecycle changed');
      }
      await this.executeAcpMessage(sessionId, [{ type: 'text', text }], provenance, permit);
    });
  }

  private withSerializedAcpPrompt<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const limiter = this.getAcpPromptLimiter(sessionId);
    const result = limiter(task);
    const cleanup = () => this.deleteAcpPromptLimiterIfDrained(sessionId, limiter);
    result.then(cleanup, cleanup);
    return result;
  }

  clearQueuedAcpPrompts(sessionId: string): void {
    const limiter = this.acpPromptLimiters.get(sessionId);
    if (!limiter) {
      return;
    }
    limiter.clearQueue();
    // A stop can kill the ACP process while the active prompt promise never
    // settles. Drop the limiter so a later restart is not queued behind that
    // stale in-flight turn.
    this.acpPromptLimiters.delete(sessionId);
  }

  private deleteAcpPromptLimiterIfDrained(sessionId: string, limiter: ConcurrencyLimit): void {
    if (
      this.acpPromptLimiters.get(sessionId) === limiter &&
      limiter.activeCount === 0 &&
      limiter.pendingCount === 0
    ) {
      this.acpPromptLimiters.delete(sessionId);
    }
  }

  private getAcpPromptLimiter(sessionId: string): ConcurrencyLimit {
    const existing = this.acpPromptLimiters.get(sessionId);
    if (existing) {
      return existing;
    }
    const limiter = createConcurrencyLimit(1, { rejectOnClear: true });
    this.acpPromptLimiters.set(sessionId, limiter);
    return limiter;
  }

  private async executeAcpMessage(
    sessionId: string,
    prompt: ContentBlock[],
    provenance: PromptProvenance,
    permit?: EventInitialPermit,
    guard?: AcpPromptGuard
  ): Promise<string> {
    const stopGeneration = this.lifecycleGate.getGeneration(sessionId);
    const minutes = permit
      ? permit.execution.turnLimitMinutes
      : await userSettingsService.getTurnLimitMinutes();
    this.assertPromptGeneration(sessionId, stopGeneration);
    const timeoutMs = turnLimitMs(minutes);
    const workspaceId = this.acpEventProcessor.getWorkspaceId(sessionId);
    let workspaceActivityGeneration: number | undefined;
    let promptCompleted = false;
    let completedReply = false;
    let promptError: unknown;
    let promptErrorSet = false;
    const promptHandle = this.runtimeManager.getClient(sessionId);
    // Scope orphan detection to each prompt turn.
    const attemptKey = this.acpEventProcessor.beginPromptTurn(sessionId);

    this.sessionDomainService.setRuntimeSnapshot(
      sessionId,
      SessionRuntimeMachine.promptStarted(getAcpWorkState(promptHandle).work)
    );

    if (workspaceId && this.workspaceBridge) {
      workspaceActivityGeneration = this.workspaceBridge.markSessionRunning(workspaceId, sessionId);
    }

    let activityTurn: object | null = null;
    this.recordActivity((activity) => {
      activityTurn = activity.beginTurn({ sessionId, workspaceId, provenance });
    });

    try {
      const observed = permit
        ? this.initialObservation(sessionId, stopGeneration, permit)
        : guard?.observePrompt?.(prompt, stopGeneration);
      const result = await this.sendRuntimePrompt(sessionId, prompt, timeoutMs, observed, guard);
      promptCompleted = true;
      completedReply = result.stopReason === 'end_turn';
      this.recordActivity((activity) =>
        activity.endTurn(activityTurn, turnOutcomeForStopReason(result.stopReason))
      );
      this.completeResolvedPromptTurn({
        sessionId,
        stopGeneration,
        stopReason: result.stopReason,
      });
      return result.stopReason;
    } catch (error) {
      if (error instanceof WorkspaceInitFenceError || error instanceof SessionPromptNotSentError) {
        this.recordActivity((activity) => activity.abandonTurn(activityTurn));
        this.abandonRejectedPrompt(sessionId, attemptKey, stopGeneration, promptHandle);
        throw error;
      }
      await this.stopTimedOutInitial(sessionId, error, permit).catch(() => {
        logger.warn('Initial prompt timeout cleanup is unconfirmed', { sessionId });
      });
      promptError = error;
      promptErrorSet = true;
      this.recordActivity((activity) =>
        isTurnAlreadyInProgressError(error)
          ? activity.abandonTurn(activityTurn)
          : activity.endTurn(activityTurn, turnOutcomeForError(error))
      );
      if (this.shouldRecordPromptFailure(sessionId, stopGeneration, error)) {
        await this.recordPromptFailure({
          sessionId,
          workspaceId,
          attemptKey,
          error,
        });
      }
      this.completeFailedPromptTurn({ sessionId, stopGeneration, attemptKey, error });
      throw error;
    } finally {
      this.finishWorkspaceActivity(workspaceId, sessionId, workspaceActivityGeneration);
      if (
        (promptCompleted || (promptErrorSet && !isTurnAlreadyInProgressError(promptError))) &&
        !this.lifecycleGate.isSessionStopping(sessionId) &&
        this.lifecycleGate.isGenerationCurrent(sessionId, stopGeneration)
      ) {
        this.schedulePRDiscoveryAfterTurn(workspaceId, promptCompleted);
        this.promptTurnCompletionService.schedule(sessionId, completedReply);
      }
    }
  }

  private abandonRejectedPrompt(
    sessionId: string,
    attemptKey: ReturnType<SessionService['acpEventProcessor']['beginPromptTurn']>,
    stopGeneration: number,
    handle: ReturnType<SessionService['runtimeManager']['getClient']>
  ): void {
    const abandoned = this.acpEventProcessor.abandonPromptTurn(sessionId, attemptKey);
    if (
      abandoned &&
      handle &&
      this.lifecycleGate.isGenerationCurrent(sessionId, stopGeneration) &&
      this.runtimeManager.getClient(sessionId) === handle &&
      !handle.isPromptInFlight
    ) {
      this.sessionDomainService.markIdle(sessionId, 'alive');
    }
  }

  private finishWorkspaceActivity(
    workspaceId: string | undefined,
    sessionId: string,
    workspaceActivityGeneration: number | undefined
  ) {
    if (workspaceId && this.workspaceBridge) {
      if (workspaceActivityGeneration === undefined) {
        this.workspaceBridge.markSessionIdle(workspaceId, sessionId);
      } else {
        this.workspaceBridge.markSessionIdle(workspaceId, sessionId, workspaceActivityGeneration);
      }
    }
  }

  private sendRuntimePrompt(
    sessionId: string,
    prompt: ContentBlock[],
    timeoutMs: number | undefined,
    observed?: import('@/backend/services/session/service/acp/acp-runtime-manager').ObservedAcpPrompt,
    guard?: AcpPromptGuard
  ) {
    if (guard) {
      return this.runtimeManager.sendPrompt(sessionId, prompt, timeoutMs, observed, guard);
    }
    return observed
      ? this.runtimeManager.sendPrompt(sessionId, prompt, timeoutMs, observed)
      : this.runtimeManager.sendPrompt(sessionId, prompt, timeoutMs);
  }

  private initialObservation(
    sessionId: string,
    generation: number,
    permit?: EventInitialPermit
  ):
    | import('@/backend/services/session/service/acp/acp-runtime-manager').ObservedAcpPrompt
    | undefined {
    const authority = this.eventAuthority;
    if (!(permit && authority)) {
      return undefined;
    }
    return {
      lifecycleGeneration: generation,
      createObservation: (source, assertRuntime) => {
        this.ownedWork?.begin(permit.attempt, source, Boolean(permit.previousResolution));
        return authority.observation(permit, source, () => {
          assertRuntime();
          if (
            !this.lifecycleGate.isGenerationCurrent(sessionId, generation) ||
            this.lifecycleGate.isSessionStopping(sessionId)
          ) {
            throw new Error('Initial lifecycle changed');
          }
        });
      },
    };
  }
  private async stopTimedOutInitial(
    sessionId: string,
    error: unknown,
    permit?: EventInitialPermit
  ): Promise<void> {
    if (permit && error instanceof PromptTimeoutError && this.eventAuthority) {
      const cancellation = new AbortController();
      const fence = await withEventEvidenceDeadline(this.eventAuthority.read(sessionId)).catch(
        () => null
      );
      const stop = await withEventEvidenceDeadline(
        this.runtimeManager.stopAndQuiesceObserved(sessionId, 'TIMEOUT', fence?.evidence?.source)
      );
      await withEventEvidenceDeadline(
        this.eventAuthority.recordStop(sessionId, stop, cancellation.signal),
        () => cancellation.abort()
      );
    }
  }

  private schedulePRDiscoveryAfterTurn(workspaceId: string | undefined, promptCompleted: boolean) {
    // ACP processes survive completed turns, including the turn that opens a PR.
    if (promptCompleted && workspaceId && this.workspaceBridge) {
      void schedulePRDiscovery(workspaceId, logger, this.workspaceBridge);
    }
  }

  private completeResolvedPromptTurn({
    sessionId,
    stopGeneration,
    stopReason,
  }: {
    sessionId: string;
    stopGeneration: number;
    stopReason: string;
  }): void {
    const isWorking = this.runtimeManager.isSessionWorking(sessionId);
    // A provider limit resolves the prompt normally for dispatch, but the
    // assignment needs recovery once any remaining work finishes.
    const errorMessage = providerLimitMessage(stopReason);
    this.completePromptTurnIfCurrent(
      sessionId,
      stopGeneration,
      `stop_reason:${stopReason}`,
      SessionRuntimeMachine.liveActivity(
        {
          working: isWorking,
          ...getAcpWorkState(this.runtimeManager.getClient(sessionId)),
        },
        errorMessage
      ),
      stopReason
    );
  }

  private completeFailedPromptTurn({
    sessionId,
    stopGeneration,
    attemptKey,
    error,
  }: {
    sessionId: string;
    stopGeneration: number;
    attemptKey: string;
    error: unknown;
  }): void {
    const runtime = SessionRuntimeMachine.failed(
      'alive',
      toErrorMessage(error),
      getAcpWorkState(this.runtimeManager.getClient(sessionId)).work
    );
    if (!isTurnAlreadyInProgressError(error)) {
      this.completePromptTurnIfCurrent(sessionId, stopGeneration, 'prompt_error', runtime);
      return;
    }
    // The provider never started this prompt: keep the running turn's tool-call tracking.
    this.acpEventProcessor.abandonPromptTurn(sessionId, attemptKey);
    if (this.lifecycleGate.isGenerationCurrent(sessionId, stopGeneration)) {
      this.sessionDomainService.setRuntimeSnapshot(sessionId, runtime);
    }
  }

  private async recordPromptFailure({
    sessionId,
    workspaceId,
    attemptKey,
    error,
  }: {
    sessionId: string;
    workspaceId: string | undefined;
    attemptKey: string;
    error: unknown;
  }): Promise<void> {
    const reason =
      error instanceof PromptTimeoutError
        ? SessionLifecycleEventReason.PROMPT_TIMEOUT
        : SessionLifecycleEventReason.PROVIDER_ERROR;
    if (!workspaceId) {
      logger.warn('Skipped prompt failure lifecycle event without workspace owner', {
        sessionId,
        attemptKey,
        reason,
      });
      return;
    }

    await this.lifecycleEventService.record({
      workspaceId,
      sessionId,
      kind: SessionLifecycleEventKind.TURN_INTERRUPTED,
      reason,
      message:
        error instanceof PromptTimeoutError
          ? turnLimitMessage(error.timeoutMs)
          : toProviderFailureChatMessage(this.acpEventProcessor.getProvider(sessionId), error),
      dedupeKey: `turn:${attemptKey}:stop`,
    });
  }

  private shouldRecordPromptFailure(
    sessionId: string,
    stopGeneration: number,
    error: unknown
  ): boolean {
    if (isTurnAlreadyInProgressError(error) || this.lifecycleGate.isSessionStopping(sessionId)) {
      return false;
    }
    return this.lifecycleGate.getGeneration(sessionId) === stopGeneration;
  }

  private completePromptTurnIfCurrent(
    sessionId: string,
    stopGeneration: number,
    orphanedToolCallReason: string,
    runtime: SessionRuntimeState,
    stopReason?: string
  ): void {
    if (!this.lifecycleGate.isGenerationCurrent(sessionId, stopGeneration)) {
      return;
    }
    this.acpEventProcessor.finishPromptTurn(sessionId, stopReason);
    this.acpEventProcessor.finalizeOrphanedToolCalls(sessionId, orphanedToolCallReason);
    this.sessionDomainService.setRuntimeSnapshot(sessionId, runtime);
  }
}
