import { vi } from 'vitest';
import type {
  AgentSessionRecord,
  ProviderIdentityExpectation,
} from '@/backend/services/session/resources/agent-session.accessor';
import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { AcpRuntimeConfigController } from '@/backend/services/session/service/acp/acp-runtime-config-controller';
import { createTestProcessHandle } from '@/backend/services/session/service/acp/acp-runtime-manager.test-helpers';
import type { AcpSessionCreationOutcome } from '@/backend/services/session/service/acp/acp-session-creation-outcome';
import { configOptions } from '@/backend/services/session/service/config/session-config-authority.test-helpers';
import { SessionConfigService } from '@/backend/services/session/service/config/session.config.service';
import { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createLifecycleHarness } from './session-lifecycle.test-helpers';

export function startupConfigOptions(
  model = 'first',
  mode = 'workspace-write'
): SessionConfigOption[] {
  return configOptions(model, mode).map((option) =>
    option.id === 'mode' && option.type === 'select'
      ? {
          ...option,
          options: ['read-only', 'workspace-write', 'agent', 'agent-full-access'].map((value) => ({
            value,
            name: value,
          })),
        }
      : option
  );
}

export function setupStartupRuntime(
  provider: 'CLAUDE' | 'CODEX',
  sessionCreationOutcome: AcpSessionCreationOutcome
) {
  const h = createLifecycleHarness({
    provider,
    providerSessionId: 'thread',
    session: { model: 'first' },
    getPermissionPreset: () => Promise.resolve('STRICT'),
  });
  let row = { ...structuredClone(h.session), updatedAt: new Date(1) };
  const hooks = {
    cas: (_number: number, _data: Partial<AgentSessionRecord>): Promise<void> => Promise.resolve(),
  };
  let writes = 0;
  const accessor = {
    findConfigSnapshotState: vi.fn(() => Promise.resolve(structuredClone(row))),
    findById: vi.fn(() => Promise.resolve(structuredClone(row))),
    update: vi.fn((_id: string, data: Partial<AgentSessionRecord>) => {
      row = { ...row, ...structuredClone(data), updatedAt: new Date(row.updatedAt.getTime() + 1) };
      return Promise.resolve(structuredClone(row));
    }),
    updateIfProviderIdentity: vi.fn(
      async (
        _id: string,
        expected: ProviderIdentityExpectation,
        data: Partial<AgentSessionRecord>
      ) => {
        await hooks.cas(++writes, data);
        if (
          expected.providerSessionId !== row.providerSessionId ||
          expected.updatedAt.getTime() !== row.updatedAt.getTime() ||
          JSON.stringify(expected.providerMetadata) !== JSON.stringify(row.providerMetadata)
        ) {
          return 0;
        }
        row = {
          ...row,
          ...structuredClone(data),
          updatedAt: new Date(row.updatedAt.getTime() + 1),
        };
        return 1;
      }
    ),
  };
  const repository = new SessionRepository(
    unsafeCoerce(accessor),
    unsafeCoerce({
      findById: () => Promise.resolve(h.workspace),
      recordSessionPresence: () => Promise.resolve(),
    })
  );
  h.repository.getSessionById.mockImplementation(repository.getSessionById.bind(repository));
  h.repository.updateSession.mockImplementation(repository.updateSession.bind(repository));
  h.repository.reconcileConfigSnapshot.mockImplementation(
    repository.reconcileConfigSnapshot.bind(repository)
  );
  h.repository.acknowledgeStartupConfiguration.mockImplementation(
    repository.acknowledgeStartupConfiguration.bind(repository)
  );
  h.repository.updatePendingLaunchConfiguration.mockImplementation(
    repository.updatePendingLaunchConfiguration.bind(repository)
  );
  const handle = createTestProcessHandle({
    provider,
    providerSessionId: 'thread',
    sessionCreationOutcome,
    connection: unsafeCoerce({
      setSessionConfigOption: ({ configId, value }: { configId: string; value: string }) =>
        Promise.resolve({
          configOptions: handle.configOptions.map((option) =>
            option.id === configId ? { ...option, currentValue: value } : option
          ),
        }),
      setSessionMode: () => Promise.resolve({}),
    }),
  });
  handle.configOptions = startupConfigOptions();
  handle.deferPromptReadiness();
  const complete = vi.spyOn(handle, 'completeConfiguration');
  const fail = vi.spyOn(handle, 'failConfiguration');
  return {
    ...h,
    handle,
    complete,
    fail,
    repositoryImpl: repository,
    hooks,
    accessor,
    row: () => structuredClone(row),
    setSession: (data: Partial<AgentSessionRecord>) => {
      row = { ...row, ...structuredClone(data) };
      Object.assign(h.session, structuredClone(data));
    },
  };
}

export function connectStartupConfig(
  h: ReturnType<typeof setupStartupRuntime>,
  runtimeManager: AcpRuntimeManager
) {
  const config = new SessionConfigService({
    repository: h.repositoryImpl,
    runtimeManager,
    sessionDomainService: unsafeCoerce(h.sessionDomainService),
    codexModelCatalogService: { getModels: () => Promise.resolve([]) },
  });
  h.sessionConfigService.requireSavedStartupAccess.mockImplementation(
    config.requireSavedStartupAccess.bind(config)
  );
  h.sessionConfigService.applyStartupModel.mockImplementation(
    config.applyStartupModel.bind(config)
  );
  h.sessionConfigService.applyConfiguredPermissionPreset.mockImplementation(
    config.applyConfiguredPermissionPreset.bind(config)
  );
  h.sessionConfigService.applyStartupLaunchPlan.mockImplementation(
    config.applyStartupLaunchPlan.bind(config)
  );
  h.sessionConfigService.applyConfiguredReasoningEffort.mockImplementation(
    config.applyConfiguredReasoningEffort.bind(config)
  );
  h.sessionConfigService.applyStartupModePreset.mockImplementation(
    config.applyStartupModePreset.bind(config)
  );
  h.sessionConfigService.persistAcpConfigSnapshot.mockImplementation(
    config.persistAcpConfigSnapshot.bind(config)
  );
  h.sessionConfigService.completeStartupConfiguration.mockImplementation(
    config.completeStartupConfiguration.bind(config)
  );
  return config;
}

export function setupStartupConfig(
  provider: 'CLAUDE' | 'CODEX' = 'CODEX',
  sessionCreationOutcome: AcpSessionCreationOutcome = { kind: 'resumed' }
) {
  const h = setupStartupRuntime(provider, sessionCreationOutcome);
  const { handle } = h;
  const controller = new AcpRuntimeConfigController();
  const runtime = {
    ...h.runtimeManager,
    setSessionModel: vi.fn((id: string, model: string) =>
      controller.setSessionModel(handle, model, id)
    ),
    setConfigOption: vi.fn((id: string, key: string, value: string) =>
      controller.setConfigOption(handle, key, value, id)
    ),
    setSessionMode: vi.fn((id: string, value: string) =>
      controller.setSessionMode(handle, value, id)
    ),
  };
  h.runtimeManager.getOrCreateClient.mockImplementation((_id, _options, handlers) => {
    handlers.onRuntimeCreated?.(handle);
    h.runtimeManager.getClient.mockReturnValue(handle);
    return Promise.resolve(handle);
  });
  const config = connectStartupConfig(h, unsafeCoerce(runtime));
  return {
    ...h,
    controller,
    runtime,
    config,
    native: (model = 'second', mode = 'workspace-write') =>
      config.applyConfigOptionsUpdateDelta(h.session.id, handle, startupConfigOptions(model, mode)),
  };
}
