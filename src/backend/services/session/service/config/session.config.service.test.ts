import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AcpProcessHandle } from '@/backend/services/session/service/acp';
import { userSettingsService } from '@/backend/services/settings';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { SessionConfigService } from './session.config.service';

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => mockLogger,
}));

vi.mock('@/backend/services/settings', () => ({
  userSettingsService: {
    get: vi.fn(),
  },
}));

describe('SessionConfigService', () => {
  const codexModelCatalogService = { getModels: vi.fn() };
  const repository = {
    reconcileConfigSnapshot: vi.fn(),
    getSessionById: vi.fn(),
    updateSession: vi.fn(),
  };

  const runtimeManager = {
    getClient: vi.fn(),
    isStopInProgress: vi.fn(() => false),
    setSessionMode: vi.fn(),
    setSessionModel: vi.fn(),
    setConfigOption: vi.fn(),
  };
  const sessionDomain = {
    emitDelta: vi.fn(),
  };

  let service: SessionConfigService;

  beforeEach(() => {
    vi.clearAllMocks();
    codexModelCatalogService.getModels.mockResolvedValue([]);

    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        provider: 'CLAUDE',
        providerMetadata: null,
      })
    );
    repository.updateSession.mockResolvedValue(unsafeCoerce({ id: 'session-1' }));

    runtimeManager.getClient.mockReturnValue(undefined);
    runtimeManager.setSessionMode.mockReset();
    runtimeManager.setSessionModel.mockReset();
    runtimeManager.setConfigOption.mockReset();

    service = new SessionConfigService({
      codexModelCatalogService,
      repository: unsafeCoerce(repository),
      runtimeManager: unsafeCoerce(runtimeManager),
      sessionDomainService: unsafeCoerce(sessionDomain),
    });
  });

  it.each(['CLAUDE', 'CODEX'] as const)(
    'advertises image and text attachments for an active %s session',
    async (provider) => {
      runtimeManager.getClient.mockReturnValue({
        provider,
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            currentValue: 'native',
            options: [{ value: 'native', name: 'Native' }],
          },
        ],
      });
      expect((await service.reader.getChatBarCapabilities('session-1')).attachments).toEqual({
        enabled: true,
        kinds: ['image', 'text'],
      });
    }
  );

  it('normalizes Claude model labels in asynchronous config option updates', () => {
    const handle = unsafeCoerce<AcpProcessHandle>({
      provider: 'CLAUDE',
      providerSessionId: 'provider-session-1',
      configOptions: [],
    });
    const incoming = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        category: 'model',
        currentValue: 'sonnet',
        options: [
          {
            value: 'sonnet',
            name: 'Sonnet',
            description: 'Sonnet 5 · Efficient for routine tasks',
          },
        ],
      },
      {
        id: 'mode',
        name: 'Mode',
        type: 'select',
        category: 'mode',
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }],
      },
    ];

    runtimeManager.getClient.mockReturnValue(handle);
    service.applyConfigOptionsUpdateDelta('session-1', handle, unsafeCoerce(incoming));

    expect(handle.configOptions.filter((option) => option.type === 'select')[0]?.options).toEqual([
      expect.objectContaining({ value: 'sonnet', name: 'Sonnet 5' }),
    ]);
    expect(sessionDomain.emitDelta).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        type: 'config_options_update',
        configOptions: handle.configOptions,
      })
    );
  });

  it('normalizes legacy Claude snapshot labels before passive options and capabilities', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        provider: 'CLAUDE',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CLAUDE',
            providerSessionId: 'provider-session-1',
            capturedAt: '2026-02-14T00:00:00.000Z',
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                type: 'select',
                category: 'model',
                currentValue: 'sonnet',
                options: [
                  {
                    value: 'sonnet',
                    name: 'Sonnet',
                    description: 'Sonnet 5 · Efficient for routine tasks',
                  },
                ],
              },
            ],
          },
        },
      })
    );

    await expect(service.reader.getSessionConfigOptionsWithFallback('session-1')).resolves.toEqual([
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        category: 'model',
        currentValue: 'sonnet',
        options: [
          {
            value: 'sonnet',
            name: 'Sonnet 5',
            description: 'Sonnet 5 · Efficient for routine tasks',
          },
        ],
      },
    ]);

    const capabilities = await service.reader.getChatBarCapabilities('session-1');
    expect(capabilities.model.options).toEqual([{ value: 'sonnet', label: 'Sonnet 5' }]);
  });

  it('returns empty config options when no ACP handle or cached snapshot exists', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        provider: 'CLAUDE',
        providerMetadata: null,
      })
    );

    await expect(service.reader.getSessionConfigOptionsWithFallback('session-1')).resolves.toEqual(
      []
    );
  });

  it('returns empty Claude capabilities when no ACP handle or cached snapshot exists', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-claude',
        provider: 'CLAUDE',
        model: 'claude-sonnet-4-5',
        providerMetadata: null,
      })
    );

    const capabilities = await service.reader.getChatBarCapabilities('session-claude');

    expect(capabilities.provider).toBe('CLAUDE');
    expect(capabilities.model.enabled).toBe(false);
    expect(capabilities.model.selected).toBeUndefined();
    expect(capabilities.model.options).toEqual([]);
  });

  it('returns CODEX provider fallback capabilities when no ACP handle is active', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-codex',
        provider: 'CODEX',
      })
    );

    const capabilities = await service.reader.getChatBarCapabilities('session-codex');

    expect(capabilities.provider).toBe('CODEX');
    expect(capabilities.model.enabled).toBe(false);
  });

  it('refreshes cached CODEX model config options from codex app-server', async () => {
    codexModelCatalogService.getModels.mockResolvedValue([
      {
        id: 'gpt-5.4-codex',
        displayName: 'GPT-5.4 Codex',
        description: 'Latest',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [
          { reasoningEffort: 'medium', description: 'Balanced' },
          { reasoningEffort: 'high', description: 'Thorough' },
        ],
        inputModalities: ['text'],
        isDefault: true,
      },
      {
        id: 'gpt-5.3-codex',
        displayName: 'GPT-5.3 Codex',
        description: 'Prior',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }],
        inputModalities: ['text'],
        isDefault: false,
      },
    ]);
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-codex',
        provider: 'CODEX',
        model: 'gpt-5.3-codex',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CODEX',
            providerSessionId: 'sess_125',
            capturedAt: '2026-02-15T00:00:00.000Z',
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                type: 'select',
                category: 'model',
                currentValue: 'gpt-5.3-codex',
                options: [{ value: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' }],
              },
              {
                id: 'reasoning_effort',
                name: 'Reasoning Effort',
                type: 'select',
                category: 'thought_level',
                currentValue: 'high',
                options: [{ value: 'high', name: 'High' }],
              },
            ],
          },
        },
      })
    );

    const configOptions = await service.reader.getSessionConfigOptionsWithFallback('session-codex');
    const modelOption = configOptions.find((option) => option.category === 'model');
    const reasoningOption = configOptions.find((option) => option.id === 'reasoning_effort');

    expect(codexModelCatalogService.getModels).toHaveBeenCalledTimes(1);
    expect(modelOption?.currentValue).toBe('gpt-5.3-codex');
    expect(modelOption?.type === 'select' ? modelOption.options : undefined).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'gpt-5.4-codex', name: 'GPT-5.4 Codex' }),
        expect.objectContaining({ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }),
      ])
    );
    expect(reasoningOption?.currentValue).toBe('medium');
  });

  it('uses codex app-server model catalog for CODEX fallback capabilities', async () => {
    codexModelCatalogService.getModels.mockResolvedValue([
      {
        id: 'gpt-5.4-codex',
        displayName: 'GPT-5.4 Codex',
        description: 'Latest',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: [
          { reasoningEffort: 'medium', description: 'Balanced' },
          { reasoningEffort: 'high', description: 'Thorough' },
        ],
        inputModalities: ['text'],
        isDefault: true,
      },
    ]);
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-codex',
        provider: 'CODEX',
        model: 'default',
        providerMetadata: null,
      })
    );

    const capabilities = await service.reader.getChatBarCapabilities('session-codex');

    expect(codexModelCatalogService.getModels).toHaveBeenCalledTimes(1);
    expect(capabilities.provider).toBe('CODEX');
    expect(capabilities.model.enabled).toBe(true);
    expect(capabilities.model.selected).toBe('gpt-5.4-codex');
    expect(capabilities.model.options).toEqual([
      { value: 'gpt-5.4-codex', label: 'GPT-5.4 Codex' },
    ]);
    expect(capabilities.reasoning).toEqual({ enabled: false, options: [] });
  });

  it('derives CODEX model/reasoning/plan-mode capabilities from cached ACP config options', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-codex',
        provider: 'CODEX',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CODEX',
            providerSessionId: 'sess_123',
            capturedAt: '2026-02-15T00:00:00.000Z',
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                type: 'select',
                category: 'model',
                currentValue: 'gpt-5-codex',
                options: [
                  { value: 'gpt-5-codex', name: 'GPT-5 Codex' },
                  { value: 'gpt-5-mini', name: 'GPT-5 Mini' },
                ],
              },
              {
                id: 'collaboration_mode',
                name: 'Mode',
                type: 'select',
                category: 'collaboration_mode',
                currentValue: 'plan',
                options: [
                  { value: 'default', name: 'Default' },
                  { value: 'plan', name: 'Plan' },
                ],
              },
              {
                id: 'reasoning_effort',
                name: 'Reasoning Effort',
                type: 'select',
                category: 'thought_level',
                currentValue: 'high',
                options: [
                  { value: 'medium', name: 'Medium', description: 'Balanced' },
                  { value: 'high', name: 'High', description: 'Thorough' },
                ],
              },
            ],
          },
        },
      })
    );

    const capabilities = await service.reader.getChatBarCapabilities('session-codex');

    expect(capabilities.provider).toBe('CODEX');
    expect(capabilities.model.options).toEqual([
      { value: 'gpt-5-codex', label: 'GPT-5 Codex' },
      { value: 'gpt-5-mini', label: 'GPT-5 Mini' },
    ]);
    expect(capabilities.reasoning.enabled).toBe(true);
    expect(capabilities.reasoning.options).toEqual([
      { value: 'medium', label: 'Medium', description: 'Balanced' },
      { value: 'high', label: 'High', description: 'Thorough' },
    ]);
    expect(capabilities.reasoning.selected).toBe('high');
    expect(capabilities.planMode.enabled).toBe(true);
    expect(capabilities.thinking.enabled).toBe(false);
  });

  it('disables plan mode when ACP config options do not advertise a plan variant', async () => {
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-codex',
        provider: 'CODEX',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CODEX',
            providerSessionId: 'sess_124',
            capturedAt: '2026-02-15T00:00:00.000Z',
            configOptions: [
              {
                id: 'mode',
                name: 'Approval Policy',
                type: 'select',
                category: 'mode',
                currentValue: 'on-failure',
                options: [{ value: 'on-failure', name: 'On Failure' }],
              },
            ],
          },
        },
      })
    );

    const capabilities = await service.reader.getChatBarCapabilities('session-codex');

    expect(capabilities.planMode.enabled).toBe(false);
  });

  it('rejects setSessionModel when requested model is not in ACP model options', async () => {
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CODEX',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            category: 'model',
            currentValue: 'gpt-5.3-codex',
            options: [
              { value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' },
              { value: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' },
            ],
          },
        ],
      })
    );
    await expect(service.mutations.setSessionModel('session-codex', 'opus')).rejects.toThrow(
      'Unsupported model'
    );
    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
    expect(runtimeManager.setSessionModel).not.toHaveBeenCalled();
  });

  it('skips thinking budget when token count is not in ACP thought-level options', async () => {
    const configOptions = [
      {
        id: 'effort',
        name: 'Effort',
        type: 'select',
        category: 'thought_level',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ];
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CLAUDE',
        providerSessionId: 'provider-session-1',
        configOptions,
      })
    );

    await service.mutations.setSessionThinkingBudget('session-1', 10_000);

    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith(
      'Skipping unsupported thinking budget for ACP session',
      expect.objectContaining({
        sessionId: 'session-1',
        provider: 'CLAUDE',
        maxTokens: 10_000,
        availableValues: ['default', 'low', 'medium', 'high'],
      })
    );
  });

  it('sets thinking budget when token count is in ACP thought-level options', async () => {
    const configOptions = [
      {
        id: 'thinking_budget',
        name: 'Thinking Budget',
        type: 'select',
        category: 'thought_level',
        currentValue: '5000',
        options: [
          { value: '5000', name: '5,000 tokens' },
          { value: '10000', name: '10,000 tokens' },
        ],
      },
    ];
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CLAUDE',
        providerSessionId: 'provider-session-1',
        configOptions,
      })
    );
    const handle = unsafeCoerce<AcpProcessHandle>(runtimeManager.getClient());
    runtimeManager.setConfigOption.mockImplementation(() => {
      handle.configOptions = unsafeCoerce(configOptions);
      return Promise.resolve(handle.configOptions);
    });

    await service.mutations.setSessionThinkingBudget('session-1', 10_000);

    expect(runtimeManager.setConfigOption).toHaveBeenCalledWith(
      'session-1',
      'thinking_budget',
      '10000'
    );
  });

  it('routes model config updates through ACP setSessionModel', async () => {
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CLAUDE',
        providerSessionId: 'provider-session-1',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            category: 'model',
            currentValue: 'default',
            options: [
              { value: 'default', name: 'Default' },
              { value: 'claude-sonnet-4-5', name: 'Sonnet 4.5' },
            ],
          },
        ],
      })
    );
    const handle = unsafeCoerce<AcpProcessHandle>(runtimeManager.getClient());
    runtimeManager.setSessionModel.mockImplementation(() => {
      handle.configOptions = unsafeCoerce([
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: 'claude-sonnet-4-5',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'claude-sonnet-4-5', name: 'Sonnet 4.5' },
          ],
        },
      ]);
      return Promise.resolve(handle.configOptions);
    });

    await service.mutations.setSessionConfigOption('session-1', 'model', 'claude-sonnet-4-5');

    expect(runtimeManager.setSessionModel).toHaveBeenCalledWith('session-1', 'claude-sonnet-4-5');
    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
  });

  it('routes mode config updates through ACP setSessionMode', async () => {
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CLAUDE',
        providerSessionId: 'provider-session-1',
        configOptions: [
          {
            id: 'mode',
            name: 'Mode',
            type: 'select',
            category: 'mode',
            currentValue: 'default',
            options: [
              { value: 'default', name: 'Default' },
              { value: 'acceptEdits', name: 'Accept Edits' },
            ],
          },
        ],
      })
    );
    const handle = unsafeCoerce<AcpProcessHandle>(runtimeManager.getClient());
    runtimeManager.setSessionMode.mockImplementation(() => {
      handle.configOptions = unsafeCoerce([
        {
          id: 'mode',
          name: 'Mode',
          type: 'select',
          category: 'mode',
          currentValue: 'acceptEdits',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'acceptEdits', name: 'Accept Edits' },
          ],
        },
      ]);
      return Promise.resolve(handle.configOptions);
    });

    await service.mutations.setSessionConfigOption('session-1', 'mode', 'acceptEdits');

    expect(runtimeManager.setSessionMode).toHaveBeenCalledWith('session-1', 'acceptEdits');
    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
  });

  it('resolves and applies the advertised plan collaboration mode', async () => {
    const modeConfig = {
      id: 'collaboration_mode',
      name: 'Collaboration Mode',
      type: 'select',
      category: 'collaboration_mode',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'PLAN', name: 'Plan' },
      ],
    };
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CODEX',
        providerSessionId: 'provider-session-1',
        configOptions: [modeConfig],
      })
    );
    const handle = unsafeCoerce<AcpProcessHandle>(runtimeManager.getClient());
    runtimeManager.setConfigOption.mockImplementation(() => {
      handle.configOptions = unsafeCoerce([{ ...modeConfig, currentValue: 'PLAN' }]);
      return Promise.resolve(handle.configOptions);
    });

    await service.mutations.setSessionCollaborationMode('session-1', 'plan');

    expect(runtimeManager.setConfigOption).toHaveBeenCalledWith(
      'session-1',
      'collaboration_mode',
      'PLAN'
    );
  });

  it('skips plan collaboration mode when the session does not advertise it', async () => {
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CLAUDE',
        providerSessionId: 'provider-session-1',
        configOptions: [
          {
            id: 'mode',
            name: 'Mode',
            type: 'select',
            category: 'mode',
            currentValue: 'default',
            options: [
              { value: 'default', name: 'Default' },
              { value: 'acceptEdits', name: 'Accept Edits' },
            ],
          },
        ],
      })
    );

    await service.mutations.setSessionCollaborationMode('session-1', 'plan');

    expect(runtimeManager.setSessionMode).not.toHaveBeenCalled();
  });

  it('tracks whitespace-only reasoning effort fallback as settings sourced', async () => {
    vi.mocked(userSettingsService.get).mockResolvedValue(
      unsafeCoerce({
        defaultCodexReasoningEffort: 'high',
      })
    );
    runtimeManager.getClient.mockReturnValue(
      unsafeCoerce({
        trackPendingConfigUpdate: vi.fn(),
        provider: 'CODEX',
        providerSessionId: 'provider-codex-1',
        configOptions: [
          {
            id: 'reasoning_effort',
            name: 'Reasoning Effort',
            type: 'select',
            category: 'thought_level',
            currentValue: 'low',
            options: [{ value: 'low', name: 'Low' }],
          },
        ],
      })
    );

    await service.mutations.setSessionReasoningEffort('session-1', '   ');

    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
    expect(mockLogger.debug).toHaveBeenCalledWith(
      'Skipping unsupported reasoning effort for ACP session',
      expect.objectContaining({
        reasoningEffort: 'high',
        source: 'settings',
      })
    );
  });

  it('updates cached config snapshot when setting config on inactive session', async () => {
    runtimeManager.getClient.mockReturnValue(undefined);
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        provider: 'CODEX',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CODEX',
            providerSessionId: 'thread_123',
            capturedAt: '2026-02-15T00:00:00.000Z',
            configOptions: [
              {
                id: 'mode',
                name: 'Access',
                type: 'select',
                category: 'mode',
                currentValue: 'workspace-write',
                options: [
                  {
                    value: 'workspace-write',
                    name: 'on-request + workspace-write',
                  },
                  {
                    value: 'agent',
                    name: 'on-failure + workspace-write',
                  },
                ],
              },
            ],
          },
        },
      })
    );

    await service.mutations.setSessionConfigOption('session-1', 'mode', 'agent');
    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
    expect(runtimeManager.setSessionMode).not.toHaveBeenCalled();
    expect(runtimeManager.setSessionModel).not.toHaveBeenCalled();
    expect(repository.updateSession).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        providerMetadata: expect.objectContaining({
          acpConfigSnapshot: expect.objectContaining({
            configOptions: expect.arrayContaining([
              expect.objectContaining({
                id: 'mode',
                currentValue: 'agent',
              }),
            ]),
          }),
        }),
      }),
      expect.any(Function)
    );
  });

  it('rejects unsupported cached config values on inactive session', async () => {
    runtimeManager.getClient.mockReturnValue(undefined);
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        provider: 'CODEX',
        providerMetadata: {
          acpConfigSnapshot: {
            provider: 'CODEX',
            providerSessionId: 'thread_123',
            capturedAt: '2026-02-15T00:00:00.000Z',
            configOptions: [
              {
                id: 'mode',
                name: 'Access',
                type: 'select',
                category: 'mode',
                currentValue: 'workspace-write',
                options: [
                  {
                    value: 'workspace-write',
                    name: 'on-request + workspace-write',
                  },
                ],
              },
            ],
          },
        },
      })
    );

    await expect(
      service.mutations.setSessionConfigOption('session-1', 'mode', 'agent-full-access')
    ).rejects.toThrow('Unsupported value');
  });

  it('retries persisting ACP config snapshot metadata once when first write fails', async () => {
    const configOptions = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        category: 'model',
        currentValue: 'claude-sonnet-4-5',
        options: [{ value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      },
    ];

    repository.reconcileConfigSnapshot
      .mockRejectedValueOnce(new Error('primary metadata write failed'))
      .mockResolvedValueOnce(unsafeCoerce({ id: 'session-1' }));
    repository.getSessionById.mockResolvedValue(
      unsafeCoerce({
        id: 'session-1',
        providerMetadata: { existing: 'metadata' },
      })
    );

    await service.persistAcpConfigSnapshot('session-1', {
      provider: 'CLAUDE',
      providerSessionId: 'provider-session-1',
      configOptions: unsafeCoerce(configOptions),
    });

    const metadataUpdates = repository.reconcileConfigSnapshot.mock.calls.filter(
      ([, update]: unknown[]) => Object.hasOwn(update as object, 'providerMetadata')
    );
    expect(metadataUpdates).toHaveLength(2);
  });

  it('no-ops gracefully for CLAUDE sessions without permission config option', async () => {
    const handle = unsafeCoerce<AcpProcessHandle>({
      provider: 'CLAUDE',
      providerSessionId: 'provider-claude-1',
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: 'sonnet',
          options: [{ value: 'sonnet', name: 'Sonnet' }],
        },
      ],
    });

    await service.applyConfiguredPermissionPreset(
      'session-1',
      unsafeCoerce({
        id: 'session-1',
        workflow: 'default',
      }),
      handle
    );

    expect(runtimeManager.setConfigOption).not.toHaveBeenCalled();
  });
});
