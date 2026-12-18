import type {
  ProviderSource,
  RuntimeStopEvidence,
} from '@/shared/acp-protocol/runtime-observation';
import type { ContentBlock, SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import type { SessionStopTarget } from '@/shared/acp-protocol/subagents';
import type {
  SubagentBrowseCapability,
  SubagentListParams,
  SubagentListResult,
  SubagentReadParams,
  SubagentReadResult,
} from '@/shared/acp-protocol/subagents';
import { AcpClientFactory } from './acp-client-factory';
import type { RuntimeOwnership } from './acp-owned-group';
import type { AcpProcessHandle } from './acp-process-handle';
import type { AcpPromptObservation, ObservedAcpPrompt } from './acp-prompt-controller';
import { AcpPromptController } from './acp-prompt-controller';
import { AcpRuntimeConfigController } from './acp-runtime-config-controller';
import type { AcpRuntimeContext, AcpRuntimeCreatedCallback } from './acp-runtime-contracts';
import { AcpSubagentBrowseError } from './acp-runtime-errors';
import type { AcpRuntimeEventHandlers, AcpRuntimePurpose } from './acp-runtime-events';
import type { AcpClientCreationOperation } from './acp-runtime-quiescence';
import { AcpRuntimeSupervisor } from './acp-runtime-supervisor';
import type { AcpSteeringOptions } from './acp-steering';
import { AcpSteeringNotSentError, AcpSteeringTimeoutError, steerAcpPrompt } from './acp-steering';
import { AcpSubagentBrowser } from './acp-subagent-browser';
import { stopAcpTarget } from './acp-targeted-stop';
import {
  createClientWithWorkspaceMcpGrant,
  type PrepareWorkspaceMcpGrant,
} from './acp-workspace-mcp-grant';
import type { AcpClientOptions } from './types';

export type { AcpRuntimeCreatedCallback } from './acp-runtime-contracts';
export { AcpBrowseSessionUnavailableError, PromptTimeoutError } from './acp-runtime-errors';

export type { ObservedAcpPrompt } from './acp-prompt-controller';
type AcpWorkAdmission = {
  run<T>(operation: () => Promise<T>): Promise<T>;
  assertOpen(): void;
};

export type AcpPromptGuard = {
  observePrompt?: (prompt: ContentBlock[], generation: number) => ObservedAcpPrompt;
  check(): Promise<void>;
  assertCurrent?(): void;
  onBeforePromptSend?(): void;
};

export class AcpRuntimeManager {
  private dataOwner?: RuntimeOwnership;

  configureDataOwner(owner: RuntimeOwnership) {
    this.dataOwner = owner;
    this.clientFactory.configureDataOwner(owner);
  }

  async ensureExclusiveRuntime(sessionId: string): Promise<'available' | 'busy' | 'unverified'> {
    if (!this.dataOwner) {
      return 'unverified';
    }
    if (
      this.supervisor.hasClientCreationOperation(sessionId) ||
      this.supervisor.isStopInProgress(sessionId) ||
      this.supervisor.getBrowseClient(sessionId)
    ) {
      return 'busy';
    }
    return this.dataOwner.ensureExclusive(sessionId);
  }

  getRuntimeIdentity(sessionId: string) {
    const owner = this.dataOwner;
    const handle = this.supervisor.getClient(sessionId);
    if (!owner || !handle) {
      return null;
    }
    const runtimeIncarnationId = this.supervisor.getRuntimeIncarnation(sessionId, handle);
    return {
      ownerId: owner.id,
      runtimeIncarnationId,
      assertCurrent: () => {
        owner.assertCurrent();
        if (
          this.supervisor.getClient(sessionId) !== handle ||
          this.supervisor.isStopInProgress(sessionId) ||
          this.supervisor.getRuntimeIncarnation(sessionId, handle) !== runtimeIncarnationId
        ) {
          throw new Error('The agent runtime is no longer current.');
        }
      },
    };
  }

  /** Reads only an installed live runtime; never starts one to obtain identity. */
  getRuntimeSource(sessionId: string): ProviderSource | null {
    const handle = this.supervisor.getClient(sessionId);
    if (handle?.eventLifecycleGeneration === undefined) {
      return null;
    }
    return {
      version: 1,
      provider: handle.provider,
      providerSessionId: handle.acpSessionId,
      runtimeIncarnationId: this.supervisor.getRuntimeIncarnation(sessionId, handle),
      lifecycleGeneration: handle.eventLifecycleGeneration,
    };
  }
  getRuntimeStopSource(sessionId: string): ProviderSource | null {
    return this.supervisor.getRuntimeStopSource(sessionId);
  }
  private readonly clientFactory: AcpClientFactory;
  private readonly promptController: AcpPromptController;
  private readonly configController = new AcpRuntimeConfigController();
  private readonly subagentBrowser = new AcpSubagentBrowser();
  private readonly supervisor: AcpRuntimeSupervisor;
  private prepareWorkspaceMcpGrant?: PrepareWorkspaceMcpGrant;
  private admission: AcpWorkAdmission = {
    run: (operation) => operation(),
    assertOpen: () => undefined,
  };

  constructor(options?: {
    acpStartupTimeoutMs?: number;
    acpSessionCreationTimeoutMs?: number;
    admission?: AcpWorkAdmission;
  }) {
    if (options?.admission) {
      this.admission = options.admission;
    }
    this.clientFactory = new AcpClientFactory(options);
    let supervisor!: AcpRuntimeSupervisor;
    this.promptController = new AcpPromptController({
      isCurrentHandle: (sessionId, handle) => supervisor.isCurrentHandle(sessionId, handle),
      stopClient: (sessionId) => supervisor.stopClient(sessionId),
    });
    supervisor = new AcpRuntimeSupervisor({
      clientFactory: {
        createClient: (params) =>
          createClientWithWorkspaceMcpGrant(params, (input) =>
            this.clientFactory.createClient(input)
          ),
      },
      cancelPrompt: (sessionId, handle) => this.promptController.cancelPrompt(sessionId, handle),
    });
    this.supervisor = supervisor;
  }

  setAcpStartupTimeoutMs(timeoutMs: number): void {
    this.clientFactory.setAcpStartupTimeoutMs(timeoutMs);
  }

  setAcpSessionCreationTimeoutMs(timeoutMs: number): void {
    this.clientFactory.setAcpSessionCreationTimeoutMs(timeoutMs);
  }

  configureAdmission(admission: AcpWorkAdmission): void {
    this.admission = admission;
  }

  configureEnvironment(options: { childProcessEnvProvider: () => NodeJS.ProcessEnv }): void {
    this.clientFactory.configureEnvironment(options);
  }

  configureWorkspaceMcpGrant(prepare: PrepareWorkspaceMcpGrant): void {
    this.prepareWorkspaceMcpGrant = prepare;
  }

  setOnClientCreated(callback: AcpRuntimeCreatedCallback): void {
    this.supervisor.setOnClientCreated(callback);
  }

  isStopInProgress(sessionId: string): boolean {
    return this.supervisor.isStopInProgress(sessionId);
  }

  getClient(sessionId: string): AcpProcessHandle | undefined {
    return this.supervisor.getClient(sessionId);
  }

  getBrowseClient(sessionId: string): AcpProcessHandle | undefined {
    return this.supervisor.getBrowseClient(sessionId);
  }

  hasObservedEmptyProviderSession(
    sessionId: string,
    provider: AcpClientOptions['provider'],
    providerSessionId: string
  ): boolean {
    return this.supervisor.hasObservedEmptyProviderSession(sessionId, provider, providerSessionId);
  }

  forgetObservedEmptyProviderSession(sessionId: string): void {
    this.supervisor.forgetObservedEmptyProviderSession(sessionId);
  }

  isBrowseOnlySession(sessionId: string): boolean {
    return this.supervisor.isBrowseOnlySession(sessionId);
  }

  hasClientCreationOperation(sessionId: string): boolean {
    return this.supervisor.hasClientCreationOperation(sessionId);
  }

  getPendingClient(sessionId: string): Promise<AcpProcessHandle> | undefined {
    return this.supervisor.getPendingClient(sessionId);
  }

  runClientCreationOperation<T>(
    sessionId: string,
    purpose: AcpRuntimePurpose,
    operation: (registration: AcpClientCreationOperation) => Promise<T>
  ): Promise<T> {
    return this.admission.run(() =>
      this.supervisor.runClientCreationOperation(sessionId, purpose, operation)
    );
  }

  stopAndQuiesceObserved(
    sessionId: string,
    cause: RuntimeStopEvidence['cause'],
    expected?: ProviderSource
  ): Promise<RuntimeStopEvidence> {
    return this.supervisor.stopAndQuiesceObserved(sessionId, cause, expected);
  }

  stopAndQuiesce(sessionId: string): Promise<void> {
    return this.supervisor.stopAndQuiesce(sessionId);
  }

  stopTarget(sessionId: string, target: SessionStopTarget): Promise<void> {
    if (this.supervisor.isStopInProgress(sessionId)) {
      return Promise.reject(
        new AcpSubagentBrowseError('PRECONDITION_FAILED', 'The parent session is stopping.')
      );
    }
    return stopAcpTarget(this.supervisor.getClient(sessionId), target);
  }

  getSubagentBrowseCapability(sessionId: string): SubagentBrowseCapability | null {
    return this.subagentBrowser.getCapability(this.supervisor.getBrowseClient(sessionId));
  }

  async listSubagents(
    sessionId: string,
    input: Omit<SubagentListParams, 'sessionId'>
  ): Promise<SubagentListResult> {
    const handle = this.supervisor.getBrowseClient(sessionId);
    const result = await this.subagentBrowser.listSubagents(handle, input);
    if (
      !handle ||
      this.supervisor.getClient(sessionId) !== handle ||
      this.supervisor.isStopInProgress(sessionId)
    ) {
      for (const item of result.subagents) {
        item.stopControl = undefined;
      }
    }
    return result;
  }

  readSubagentTranscript(
    sessionId: string,
    input: Omit<SubagentReadParams, 'sessionId'>
  ): Promise<SubagentReadResult> {
    return this.subagentBrowser.readSubagentTranscript(
      this.supervisor.getBrowseClient(sessionId),
      input
    );
  }

  getOrCreateClient(
    sessionId: string,
    options: AcpClientOptions,
    handlers: AcpRuntimeEventHandlers,
    context: AcpRuntimeContext
  ): Promise<AcpProcessHandle> {
    const prepare = this.prepareWorkspaceMcpGrant;
    const clientOptions = prepare
      ? {
          ...options,
          prepareWorkspaceMcpGrant: (incarnationId: string) =>
            prepare({
              sessionId,
              workspaceId: context.workspaceId,
              incarnationId,
              isActive: () => {
                const handle = this.supervisor.getClient(sessionId);
                return Boolean(
                  handle &&
                  !this.supervisor.isStopInProgress(sessionId) &&
                  !handle.configurationReady &&
                  this.supervisor.getRuntimeIncarnation(sessionId, handle) === incarnationId
                );
              },
            }),
        }
      : options;
    return this.admission.run(() =>
      this.supervisor.getOrCreateClient(sessionId, clientOptions, handlers, context)
    );
  }

  beginShutdown(): string[] {
    return this.supervisor.beginShutdown();
  }

  stopClient(sessionId: string): Promise<void> {
    return this.supervisor.stopClient(sessionId);
  }

  sendPrompt(
    sessionId: string,
    prompt: ContentBlock[],
    timeoutMs?: number,
    observed?: ObservedAcpPrompt,
    guard?: AcpPromptGuard
  ): Promise<{ stopReason: string }> {
    return this.admission.run(() =>
      this.sendAdmittedPrompt(sessionId, prompt, timeoutMs, observed, guard)
    );
  }

  private async sendAdmittedPrompt(
    sessionId: string,
    prompt: ContentBlock[],
    timeoutMs?: number,
    observed?: ObservedAcpPrompt,
    guard?: AcpPromptGuard
  ): Promise<{ stopReason: string }> {
    const handle = this.requireInstalledHandle(sessionId);
    while (handle.configurationReady !== undefined || handle.pendingConfigUpdates !== undefined) {
      await Promise.all([handle.configurationReady, handle.pendingConfigUpdates]);
    }
    if (
      this.supervisor.getClient(sessionId) !== handle ||
      this.supervisor.isStopInProgress(sessionId) ||
      !handle.isRunning()
    ) {
      throw new Error(`ACP session is not ready for prompts: ${sessionId}`);
    }
    const providerSessionId = handle.acpSessionId;
    const identity = this.getRuntimeIdentity(sessionId);
    const revision = handle.promptRevision;
    let observation: AcpPromptObservation | undefined;
    const checkAuthority =
      identity && this.dataOwner
        ? await this.dataOwner.preparePrompt(
            sessionId,
            identity.runtimeIncarnationId,
            false,
            !!guard?.observePrompt
          )
        : undefined;
    const assertCurrent = () => {
      identity?.assertCurrent();
      checkAuthority?.(observation?.attemptId);
      if (
        this.supervisor.getClient(sessionId) !== handle ||
        this.supervisor.isStopInProgress(sessionId) ||
        !handle.isRunning() ||
        handle.acpSessionId !== providerSessionId ||
        handle.configurationReady !== undefined ||
        handle.pendingConfigUpdates !== undefined
      ) {
        throw new Error('Observed prompt runtime or configuration changed');
      }
    };
    if (guard) {
      await guard.check();
    }
    assertCurrent();
    guard?.assertCurrent?.();
    this.supervisor.forgetObservedEmptyProviderSession(sessionId);
    if (observed) {
      handle.eventLifecycleGeneration = observed.lifecycleGeneration;
    }
    observation = observed?.createObservation(
      {
        version: 1,
        provider: handle.provider,
        providerSessionId,
        runtimeIncarnationId: this.supervisor.getRuntimeIncarnation(sessionId, handle),
        lifecycleGeneration: observed.lifecycleGeneration,
      },
      assertCurrent
    );
    return await this.promptController.sendPrompt(
      sessionId,
      handle,
      prompt,
      timeoutMs,
      observation,
      () => {
        assertCurrent();
        if (handle.promptRevision !== revision) {
          throw new Error('The active turn changed before dispatch');
        }
        guard?.assertCurrent?.();
        guard?.onBeforePromptSend?.();
        identity?.assertCurrent();
      }
    );
  }

  /** Adds input to the active turn while its original prompt keeps owning completion. */
  async steerSession(
    sessionId: string,
    prompt: ContentBlock[],
    options?: AcpSteeringOptions
  ): Promise<{ outcome: 'injected' | 'promptRequired' }> {
    this.admission.assertOpen();
    const handle = this.supervisor.getInstalledHandle(sessionId);
    if (!handle?.isPromptInFlight) {
      return { outcome: 'promptRequired' };
    }
    if (
      this.supervisor.isStopInProgress(sessionId) ||
      this.supervisor.getClient(sessionId) !== handle ||
      !handle.isRunning() ||
      handle.configurationReady !== undefined
    ) {
      throw new AcpSteeringNotSentError(`ACP session is not ready for steering: ${sessionId}`);
    }
    return this.admission.run(() => this.steerAdmittedTurn(sessionId, handle, prompt, options));
  }

  /** Update readiness must wait for timeout cleanup even after the prompt slot clears. */
  private async steerAdmittedTurn(
    sessionId: string,
    handle: AcpProcessHandle,
    prompt: ContentBlock[],
    options?: AcpSteeringOptions
  ) {
    try {
      const revision = handle.promptRevision;
      const identity = this.getRuntimeIdentity(sessionId);
      const providerSessionId = handle.acpSessionId;
      let observation: AcpPromptObservation | undefined;
      const notSent = (cause: unknown) =>
        new AcpSteeringNotSentError('Steering authorization changed before dispatch', { cause });
      const checkAuthority =
        identity && this.dataOwner
          ? await this.dataOwner
              .preparePrompt(
                sessionId,
                identity.runtimeIncarnationId,
                true,
                !!options?.observePrompt
              )
              .catch((error) => {
                throw notSent(error);
              })
          : undefined;
      const assertCurrent = () => {
        try {
          identity?.assertCurrent();
          checkAuthority?.(observation?.attemptId);
        } catch (error) {
          throw notSent(error);
        }
        if (
          !handle.isPromptInFlight ||
          handle.promptRevision !== revision ||
          handle.acpSessionId !== providerSessionId ||
          this.supervisor.getClient(sessionId) !== handle ||
          this.supervisor.isStopInProgress(sessionId) ||
          !handle.isRunning() ||
          handle.configurationReady !== undefined
        ) {
          throw new AcpSteeringNotSentError('The active turn changed during steering');
        }
      };
      const observed = options?.observePrompt?.(prompt, options.lifecycleGeneration ?? 0);
      observation = observed?.createObservation(
        {
          version: 1,
          provider: handle.provider,
          providerSessionId,
          runtimeIncarnationId: this.supervisor.getRuntimeIncarnation(sessionId, handle),
          lifecycleGeneration: observed.lifecycleGeneration,
        },
        assertCurrent
      );
      return await steerAcpPrompt(handle, prompt, options, observation, assertCurrent);
    } catch (error) {
      if (error instanceof AcpSteeringTimeoutError && options?.preserveRuntimeOnTimeout) {
        error.message = options.observePrompt
          ? 'Steering acknowledgment timed out. The turn continues. Review delivery before retrying.'
          : 'Mail signal steering acknowledgment timed out. The active turn continues and the signal remains queued.';
      }
      if (
        error instanceof AcpSteeringTimeoutError &&
        !options?.preserveRuntimeOnTimeout &&
        this.supervisor.isCurrentHandle(sessionId, handle)
      ) {
        // A timed-out request may still be accepted. Kill this incarnation before
        // releasing the queue claim. Closing transport also rejects cancellation
        // RPCs belonging to an already-pending stop of this hung adapter.
        try {
          try {
            handle.connection.close();
          } finally {
            handle.isPromptInFlight = false;
            await this.supervisor.stopClient(sessionId);
          }
        } catch (cleanupError) {
          // Keep the timeout identity: callers must not automatically retry input
          // whose delivery is uncertain, even when runtime cleanup also fails.
          error.cause = cleanupError;
          error.message = 'Steering acknowledgment timed out. Runtime cleanup reported an error.';
        }
      }
      throw error;
    }
  }

  /** Returns true when a prompt was actually in flight and got cancelled. */
  async cancelPrompt(sessionId: string): Promise<boolean> {
    return await this.promptController.cancelPrompt(
      sessionId,
      this.supervisor.getInstalledHandle(sessionId)
    );
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<SessionConfigOption[]> {
    return await this.configController.setConfigOption(
      this.requireInstalledHandle(sessionId),
      configId,
      value,
      sessionId
    );
  }

  async setSessionMode(sessionId: string, modeId: string): Promise<SessionConfigOption[]> {
    return await this.configController.setSessionMode(
      this.requireInstalledHandle(sessionId),
      modeId,
      sessionId
    );
  }

  async setSessionModel(sessionId: string, modelId: string): Promise<SessionConfigOption[]> {
    return await this.configController.setSessionModel(
      this.requireInstalledHandle(sessionId),
      modelId,
      sessionId
    );
  }

  stopAllClients(timeoutMs = 5000): Promise<void> {
    return this.supervisor.stopAllClients(timeoutMs);
  }

  getAllClients(): IterableIterator<[string, AcpProcessHandle]> {
    return this.supervisor.getAllClients();
  }

  isSessionRunning(sessionId: string): boolean {
    return this.supervisor.isSessionRunning(sessionId);
  }

  isSessionWorking(sessionId: string): boolean {
    return this.supervisor.isSessionWorking(sessionId);
  }

  isSessionPromptInFlight(sessionId: string): boolean {
    return this.supervisor.isSessionPromptInFlight(sessionId);
  }

  isAnySessionWorking(sessionIds: string[]): boolean {
    return this.supervisor.isAnySessionWorking(sessionIds);
  }

  getAllActiveProcesses(): Array<{
    sessionId: string;
    pid: number | undefined;
    status: string;
    isRunning: boolean;
    isPromptInFlight: boolean;
    provider: string;
  }> {
    return this.supervisor.getAllActiveProcesses();
  }

  private requireInstalledHandle(sessionId: string): AcpProcessHandle {
    const handle = this.supervisor.getInstalledHandle(sessionId);
    if (!handle) {
      throw new Error(`No ACP session found for sessionId: ${sessionId}`);
    }
    return handle;
  }
}

function createAcpRuntimeManager(): AcpRuntimeManager {
  return new AcpRuntimeManager();
}

export const acpRuntimeManager = createAcpRuntimeManager();
