import { join } from 'node:path';
import { configService } from '@/backend/services/config.service';
import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import type { AcpProcessHandle, AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { fetchAccountSessionLaunchOptions } from '@/backend/services/session/service/config/launch-options/session-launch-options-provider';
import { LaunchOptionsStore } from '@/backend/services/session/service/config/launch-options/session-launch-options-store';
import { SessionLaunchOptionsService } from '@/backend/services/session/service/config/launch-options/session-launch-options.service';
import type { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import type { CodexModelCatalogService } from '@/backend/services/session/service/providers/codex-model-catalog.service';
import {
  sessionDomainService as defaultSessionDomainService,
  type SessionDomainService,
} from '@/backend/services/session/service/store/session-domain.service';
import { userSettingsService } from '@/backend/services/settings';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import type { ChatBarCapabilities } from '@/shared/chat-capabilities';
import type { SessionLaunchOptions } from '@/shared/session-launch';
import type { SessionPermissionPreset } from '@prisma-gen/client';
import { SessionConfigMutations } from './session-config-mutations';
import { SessionConfigReader } from './session-config-projection';
import type { PersistAcpConfigSnapshotParams } from './session-config-snapshot-persistence';
import { SessionConfigWriter } from './session-config-writer';
import { SessionInactiveConfigOptions } from './session-inactive-config-options';
import { SessionStartupConfiguration } from './session-startup-configuration';
import type { CompleteStartupConfigurationParams } from './session-startup-configuration-finalizer';

export type { PersistAcpConfigSnapshotParams } from './session-config-snapshot-persistence';

type LaunchOptions = Pick<SessionLaunchOptionsService, 'getOptions'> &
  Partial<Pick<SessionLaunchOptionsService, 'warm' | 'stop'>>;

export type SessionConfigServiceDependencies = {
  persistQueuedSettings?: import('./session-queued-settings').PersistSettings;
  eventAuthority?: { assertOrdinary(sessionId: string): Promise<void> };
  repository: SessionRepository;
  runtimeManager: AcpRuntimeManager;
  codexModelCatalogService: Pick<CodexModelCatalogService, 'getModels'>;
  sessionDomainService?: SessionDomainService;
  launchOptionsService?: LaunchOptions;
};

type SessionStartupModePreset = 'non_interactive' | 'plan';

/**
 * Session configuration API. Each responsibility has one owner:
 * `writer` accepts, persists and publishes native configuration writes;
 * `reader` projects live or stored configuration; `startup` applies launch
 * configuration to a new runtime; `mutations` applies live and stopped edits.
 */
export class SessionConfigService {
  readonly writer: SessionConfigWriter;
  readonly reader: SessionConfigReader;
  readonly startup: SessionStartupConfiguration;
  readonly mutations: SessionConfigMutations;

  private readonly launchOptions: LaunchOptions;

  stopLaunchOptions(): Promise<void> {
    return this.launchOptions.stop?.() ?? Promise.resolve();
  }

  warmLaunchOptions(): Promise<void> {
    return this.launchOptions.warm?.() ?? Promise.resolve();
  }

  getLaunchOptions(
    input: Parameters<SessionLaunchOptionsService['getOptions']>[0]
  ): Promise<SessionLaunchOptions> {
    return this.launchOptions.getOptions(input);
  }

  constructor(options: SessionConfigServiceDependencies) {
    const { repository, runtimeManager, codexModelCatalogService } = options;
    this.launchOptions =
      options.launchOptionsService ??
      new SessionLaunchOptionsService({
        fetchOptions: fetchAccountSessionLaunchOptions,
        store: new LaunchOptionsStore(
          join(configService.getBaseDir(), 'cache', 'session-launch-options.json')
        ),
        getSettings: () => userSettingsService.get(),
      });
    this.writer = new SessionConfigWriter(
      runtimeManager,
      repository,
      options.sessionDomainService ?? defaultSessionDomainService
    );
    this.reader = new SessionConfigReader(runtimeManager, repository, codexModelCatalogService);
    this.startup = new SessionStartupConfiguration(runtimeManager, repository, this.writer);
    this.mutations = new SessionConfigMutations(
      runtimeManager,
      repository,
      this.writer,
      new SessionInactiveConfigOptions(
        repository,
        runtimeManager,
        codexModelCatalogService,
        this.writer
      ),
      options.eventAuthority,
      options.persistQueuedSettings
    );
  }

  // Runtime lifecycle

  requireSavedStartupAccess(handle: AcpProcessHandle, metadata: unknown): void {
    this.startup.requireSavedStartupAccess(handle, metadata);
  }

  applyStartupModel(sessionId: string, handle: AcpProcessHandle, model: string): Promise<void> {
    return this.startup.applyStartupModel(sessionId, handle, model);
  }

  applyStartupLaunchPlan(
    sessionId: string,
    session: AgentSessionRecord,
    handle: AcpProcessHandle,
    preset: SessionPermissionPreset | undefined,
    override?: boolean
  ): Promise<void> {
    return this.startup.applyStartupLaunchPlan(sessionId, session, handle, preset, override);
  }

  applyStartupModePreset(
    sessionId: string,
    handle: AcpProcessHandle,
    startupModePreset: SessionStartupModePreset | undefined,
    workflow: string,
    options?: {
      persistSnapshot?: (
        sessionId: string,
        params: PersistAcpConfigSnapshotParams
      ) => Promise<void>;
    }
  ): Promise<void> {
    return this.startup.applyStartupModePreset(
      sessionId,
      handle,
      startupModePreset,
      workflow,
      options
    );
  }

  applyConfiguredPermissionPreset(
    sessionId: string,
    session: AgentSessionRecord,
    handle: AcpProcessHandle,
    preResolvedPreset?: SessionPermissionPreset
  ): Promise<void> {
    return this.startup.applyConfiguredPermissionPreset(
      sessionId,
      session,
      handle,
      preResolvedPreset
    );
  }

  applyConfiguredReasoningEffort(
    sessionId: string,
    handle: AcpProcessHandle,
    options?: {
      persistSnapshot?: boolean;
      emitUpdates?: boolean;
      session?: AgentSessionRecord;
      reasoningEffort?: string | null;
    }
  ): Promise<void> {
    return this.startup.applyConfiguredReasoningEffort(sessionId, handle, options);
  }

  completeStartupConfiguration(
    sessionId: string,
    params: CompleteStartupConfigurationParams
  ): Promise<void> {
    return this.startup.completeStartupConfiguration(sessionId, params);
  }

  buildAcpChatBarCapabilities(handle: AcpProcessHandle): ChatBarCapabilities {
    return this.reader.buildAcpChatBarCapabilities(handle);
  }

  applyConfigOptionsUpdateDelta(
    sessionId: string,
    handle: AcpProcessHandle,
    configOptions: SessionConfigOption[],
    isCurrentSource?: () => boolean
  ): void {
    this.mutations.applyConfigOptionsUpdateDelta(sessionId, handle, configOptions, isCurrentSource);
  }

  persistAcpConfigSnapshot(
    sessionId: string,
    params: PersistAcpConfigSnapshotParams
  ): Promise<void> {
    return this.writer.persistAcpConfigSnapshot(sessionId, params);
  }

  releaseSessionConfiguration(sessionId: string): void {
    this.writer.release(sessionId);
    this.mutations.release(sessionId);
  }
}
