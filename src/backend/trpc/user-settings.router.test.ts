import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import { deferred } from '@/test-utils/deferred';
import type { RequestTrustInfo } from './trpc';

const mockGet = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const mockGetWorkspaceOrder = vi.hoisted(() => vi.fn());
const mockUpdateWorkspaceOrder = vi.hoisted(() => vi.fn());
const mockExecCommand = vi.hoisted(() => vi.fn());
const mockGetClaudeModels = vi.hoisted(() => vi.fn());
const mockGetEnabledClaudeProfiles = vi.hoisted(() => vi.fn());
const mockGetCodexModels = vi.hoisted(() => vi.fn());

vi.mock('@/backend/lib/shell', () => ({
  execCommand: (...args: unknown[]) => mockExecCommand(...args),
}));

import { userSettingsRouter } from './user-settings.trpc';

function createCaller(requestTrust?: RequestTrustInfo) {
  return userSettingsRouter.createCaller({
    requestTrust,
    appContext: {
      services: {
        configService: {
          getCorsConfig: () => ({ allowedOrigins: ['http://localhost:3000'] }),
        },
        claudeAccountService: {
          getEnabledProfileIds: mockGetEnabledClaudeProfiles,
        },
        claudeModelCatalogService: {
          getModels: (...args: unknown[]) => mockGetClaudeModels(...args),
        },
        codexModelCatalogService: {
          getModels: (...args: unknown[]) => mockGetCodexModels(...args),
        },
        userSettingsQueryService: {
          get: (...args: unknown[]) => mockGet(...args),
          update: (...args: unknown[]) => mockUpdate(...args),
          getWorkspaceOrder: (...args: unknown[]) => mockGetWorkspaceOrder(...args),
          updateWorkspaceOrder: (...args: unknown[]) => mockUpdateWorkspaceOrder(...args),
        },
      },
    },
  } as never);
}

describe('userSettingsRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetClaudeModels.mockReset();
    mockGetCodexModels.mockReset();
    mockGetClaudeModels.mockResolvedValue([
      { id: 'default', displayName: 'Default', description: null },
    ]);
    mockGetCodexModels.mockResolvedValue([
      {
        id: 'gpt-5-codex',
        displayName: 'GPT-5 Codex',
        description: null,
        supportedReasoningEfforts: [],
      },
    ]);
  });

  it('offers models from verified Auto profiles without a native login', async () => {
    mockGetEnabledClaudeProfiles.mockResolvedValue(['work', 'personal', 'signed-out']);
    mockGetClaudeModels.mockImplementation(async (id) => {
      if (id === 'signed-out') {
        throw new ApplicationError('PRECONDITION_FAILED', 'Sign in to the registered profile.');
      }
      if (!id) {
        throw new Error('Native profile signed out');
      }
      const model = id === 'work' ? 'opus' : 'sonnet';
      return [{ id: model, displayName: model, description: null }];
    });
    const { CLAUDE } = await createCaller({
      isLocal: true,
      remoteAddress: '127.0.0.1',
    }).getProviderOptions({ claudeAuto: true });
    expect(CLAUDE.models.map((model) => model.value)).toEqual(['opus', 'sonnet']);
    expect(mockGetClaudeModels).not.toHaveBeenCalledWith();
  });

  it('reports an unlinked Auto profile without showing Native models', async () => {
    mockGetEnabledClaudeProfiles.mockResolvedValue(['unlinked']);
    mockGetClaudeModels.mockRejectedValue(
      new ApplicationError(
        'PRECONDITION_FAILED',
        'Link this Claude account to a local Claude Code profile to continue.'
      )
    );
    const { CLAUDE } = await createCaller({
      isLocal: true,
      remoteAddress: '127.0.0.1',
    }).getProviderOptions({ claudeAuto: true });
    expect(CLAUDE).toMatchObject({
      models: [],
      error: 'Link this Claude account to a local Claude Code profile to continue.',
    });
    expect(mockGetClaudeModels).toHaveBeenCalledExactlyOnceWith('unlinked');
  });

  it.each([null, 1, 30, 240, 10_080])('saves turn limit %s', async (turnLimitMinutes) => {
    await createCaller().update({ turnLimitMinutes });
    expect(mockUpdate).toHaveBeenCalledWith({ turnLimitMinutes });
  });
  it.each([0, -1, 1.5, 10_081, '240'])(
    'rejects invalid turn limit %s',
    async (turnLimitMinutes) => {
      await expect(createCaller().update({ turnLimitMinutes } as never)).rejects.toThrow();
      expect(mockUpdate).not.toHaveBeenCalled();
    }
  );

  it.each([null, 5, 30, 1440])('saves idle suspension %s', async (idleSessionSuspendMinutes) => {
    await createCaller().update({ idleSessionSuspendMinutes });
    expect(mockUpdate).toHaveBeenCalledWith({ idleSessionSuspendMinutes });
  });
  it.each([0, 4, 2.5, 1441])('rejects invalid idle suspension %s', async (minutes) => {
    await expect(createCaller().update({ idleSessionSuspendMinutes: minutes })).rejects.toThrow();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('accepts the child workspace toggle without dropping false', async () => {
    await createCaller().update({ childWorkspacesEnabled: false });
    expect(mockUpdate).toHaveBeenCalledWith({ childWorkspacesEnabled: false });
  });

  it.each(['Custom instructions', null])('saves ticket prompt %s', async (prompt) => {
    await createCaller().update({ ticketDispatchPrompt: prompt });
    expect(mockUpdate).toHaveBeenCalledWith({ ticketDispatchPrompt: prompt });
  });
  it.each(['', '   ', 'a'.repeat(20_001)])('rejects invalid ticket prompts', async (prompt) => {
    await expect(createCaller().update({ ticketDispatchPrompt: prompt })).rejects.toThrow();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('gets and updates settings', async () => {
    mockGet.mockResolvedValue({
      preferredIde: 'cursor',
      customIdeCommand: null,
      ratchetReplyToPrComments: true,
      defaultClaudeModel: 'sonnet',
      defaultCodexModel: 'default',
      defaultClaudeReasoningEffort: null,
      defaultCodexReasoningEffort: null,
    });
    mockUpdate.mockResolvedValue({
      preferredIde: 'vscode',
      customIdeCommand: null,
      ratchetReplyToPrComments: false,
      defaultClaudeModel: 'sonnet',
      defaultCodexModel: 'default',
      defaultClaudeReasoningEffort: null,
      defaultCodexReasoningEffort: null,
    });

    const caller = createCaller();
    await expect(caller.get()).resolves.toEqual({
      preferredIde: 'cursor',
      customIdeCommand: null,
      ratchetReplyToPrComments: true,
      defaultClaudeModel: 'sonnet',
      defaultCodexModel: 'default',
      defaultClaudeReasoningEffort: null,
      defaultCodexReasoningEffort: null,
    });
    await expect(
      caller.update({
        preferredIde: 'vscode',
        playSoundOnComplete: true,
        ratchetReplyToPrComments: false,
      })
    ).resolves.toEqual({
      preferredIde: 'vscode',
      customIdeCommand: null,
      ratchetReplyToPrComments: false,
      defaultClaudeModel: 'sonnet',
      defaultCodexModel: 'default',
      defaultClaudeReasoningEffort: null,
      defaultCodexReasoningEffort: null,
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      preferredIde: 'vscode',
      playSoundOnComplete: true,
      ratchetReplyToPrComments: false,
    });
  });

  it('updates the ratchet review trigger mode', async () => {
    mockUpdate.mockResolvedValue({
      ratchetReviewTriggerMode: 'ALL_REVIEW_FEEDBACK',
    });

    const caller = createCaller();

    await expect(
      caller.update({
        ratchetReviewTriggerMode: 'ALL_REVIEW_FEEDBACK',
      })
    ).resolves.toEqual({
      ratchetReviewTriggerMode: 'ALL_REVIEW_FEEDBACK',
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      ratchetReviewTriggerMode: 'ALL_REVIEW_FEEDBACK',
    });
  });

  it('accepts valid appearance settings and normalizes colors', async () => {
    mockUpdate.mockImplementation(async (input: unknown) => input);
    const caller = createCaller();

    await caller.update({
      appearanceColorScheme: 'github',
      appearanceBackgroundColor: '#ABC',
      appearanceForegroundColor: null,
      appearanceFontScale: 125,
      appearanceFontSans: '"Atkinson Hyperlegible", sans-serif',
      appearanceFontMono: null,
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      appearanceColorScheme: 'github',
      appearanceBackgroundColor: '#aabbcc',
      appearanceForegroundColor: null,
      appearanceFontScale: 125,
      appearanceFontSans: '"Atkinson Hyperlegible", sans-serif',
      appearanceFontMono: null,
    });
  });

  it.each([
    { appearanceColorScheme: 'dracula' },
    { appearanceBackgroundColor: 'red' },
    { appearanceFontScale: 40 },
    { appearanceFontScale: 102 },
    { appearanceFontScale: 102.5 },
    { appearanceFontMono: 'Inter; background: url(x)' },
  ])('rejects invalid appearance input %j', async (input) => {
    const caller = createCaller();
    await expect(caller.update(input as never)).rejects.toThrow();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('saves the child review concurrency limit', async () => {
    const caller = createCaller();
    await caller.update({ maxConcurrentChildReviews: 5 });
    expect(mockUpdate).toHaveBeenCalledWith({ maxConcurrentChildReviews: 5 });
  });

  it.each([
    { maxConcurrentChildReviews: 0 },
    { maxConcurrentChildReviews: 11 },
    { maxConcurrentChildReviews: 2.5 },
  ])('rejects an out-of-range child review limit %j', async (input) => {
    const caller = createCaller();
    await expect(caller.update(input as never)).rejects.toThrow();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('requires command when preferred ide is custom', async () => {
    const caller = createCaller();
    await expect(caller.update({ preferredIde: 'custom' })).rejects.toThrow(
      'Custom IDE command is required when using custom IDE'
    );
  });

  it('passes provider default model updates through to the query service', async () => {
    mockUpdate.mockResolvedValue({
      preferredIde: 'cursor',
      customIdeCommand: null,
      defaultClaudeModel: 'Opus',
      defaultCodexModel: 'gpt-5-codex',
      defaultClaudeReasoningEffort: 'medium',
      defaultCodexReasoningEffort: 'high',
    });

    const caller = createCaller();

    await expect(
      caller.update({
        defaultClaudeModel: 'Opus',
        defaultCodexModel: 'gpt-5-codex',
        defaultClaudeReasoningEffort: 'medium',
        defaultCodexReasoningEffort: 'high',
      })
    ).resolves.toEqual({
      preferredIde: 'cursor',
      customIdeCommand: null,
      defaultClaudeModel: 'Opus',
      defaultCodexModel: 'gpt-5-codex',
      defaultClaudeReasoningEffort: 'medium',
      defaultCodexReasoningEffort: 'high',
    });

    expect(mockUpdate).toHaveBeenCalledWith({
      defaultClaudeModel: 'Opus',
      defaultCodexModel: 'gpt-5-codex',
      defaultClaudeReasoningEffort: 'medium',
      defaultCodexReasoningEffort: 'high',
    });
  });

  it('returns provider options from dynamic Claude and Codex catalogs', async () => {
    mockGetClaudeModels.mockResolvedValue([
      {
        id: 'default',
        displayName: 'Default — Opus 4.8 (1M)',
        description: 'Opus 4.8 with 1M context · Best for everyday tasks',
      },
      {
        id: 'claude-fable-5[1m]',
        displayName: 'Fable 5',
        description: 'Fable 5 · Most capable for hard tasks',
      },
      {
        id: 'sonnet',
        displayName: 'Sonnet 5',
        description: 'Sonnet 5 · Efficient for routine tasks',
      },
    ]);
    mockGetCodexModels.mockResolvedValue([
      {
        id: 'gpt-5-codex',
        displayName: 'GPT-5 Codex',
        description: 'Coding model',
        supportedReasoningEfforts: [
          { reasoningEffort: 'low', description: 'Fast' },
          { reasoningEffort: 'extra_high', description: 'Deep' },
        ],
      },
      {
        id: 'gpt-5-codex-mini',
        displayName: '',
        description: null,
        supportedReasoningEfforts: [
          { reasoningEffort: 'low', description: 'Duplicate' },
          { reasoningEffort: 'medium-plus', description: null },
        ],
      },
    ]);

    await expect(createCaller().getProviderOptions()).resolves.toEqual({
      CLAUDE: {
        source: 'cli',
        models: [
          {
            value: 'default',
            label: 'Default — Opus 4.8 (1M)',
            description: 'Opus 4.8 with 1M context · Best for everyday tasks',
          },
          {
            value: 'claude-fable-5[1m]',
            label: 'Fable 5',
            description: 'Fable 5 · Most capable for hard tasks',
          },
          {
            value: 'sonnet',
            label: 'Sonnet 5',
            description: 'Sonnet 5 · Efficient for routine tasks',
          },
        ],
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ],
      },
      CODEX: {
        source: 'cli',
        models: [
          { value: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Coding model' },
          { value: 'gpt-5-codex-mini', label: 'gpt-5-codex-mini', description: null },
        ],
        efforts: [
          { value: 'low', label: 'Low', description: 'Fast' },
          { value: 'extra_high', label: 'Extra High', description: 'Deep' },
          { value: 'medium-plus', label: 'Medium Plus' },
        ],
      },
    });
  });

  it('returns unavailable choices for a failed account-specific catalog', async () => {
    mockGetCodexModels.mockRejectedValue(new Error('Selected account is unavailable'));
    await expect(
      createCaller().getProviderOptions({ codexAccountId: 'managed' })
    ).resolves.toMatchObject({
      CODEX: {
        source: 'fallback',
        error: 'Selected account is unavailable',
        models: [],
        efforts: [],
      },
    });
    expect(mockGetCodexModels).toHaveBeenCalledExactlyOnceWith('managed');
  });
  it('falls back to static Codex provider options when catalog loading fails', async () => {
    mockGetCodexModels.mockRejectedValue(new Error('codex unavailable'));

    await expect(createCaller().getProviderOptions()).resolves.toMatchObject({
      CODEX: {
        source: 'fallback',
        error: 'codex unavailable',
        models: [
          { value: 'default', label: 'Default' },
          { value: 'gpt-5-codex', label: 'GPT-5 Codex' },
        ],
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ],
      },
    });
  });

  it('falls back to static Claude options without affecting dynamic Codex options', async () => {
    mockGetClaudeModels.mockRejectedValue(new Error('claude unavailable'));

    await expect(createCaller().getProviderOptions()).resolves.toMatchObject({
      CLAUDE: {
        source: 'fallback',
        error: 'claude unavailable',
        models: [
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'opus', label: 'Opus' },
          { value: 'haiku', label: 'Haiku' },
          { value: 'fable', label: 'Fable' },
        ],
      },
      CODEX: { source: 'cli' },
    });
  });

  it('keeps dynamic Claude options when Codex catalog loading fails', async () => {
    mockGetClaudeModels.mockResolvedValue([
      {
        id: 'claude-fable-5[1m]',
        displayName: 'Fable 5',
        description: 'Fable 5 · Most capable for hard tasks',
      },
    ]);
    mockGetCodexModels.mockRejectedValue(new Error('codex unavailable'));

    await expect(createCaller().getProviderOptions()).resolves.toMatchObject({
      CLAUDE: {
        source: 'cli',
        models: [
          {
            value: 'claude-fable-5[1m]',
            label: 'Fable 5',
            description: 'Fable 5 · Most capable for hard tasks',
          },
        ],
      },
      CODEX: {
        source: 'fallback',
        error: 'codex unavailable',
      },
    });
  });

  it('starts both provider catalog discoveries concurrently', async () => {
    const claudeStarted = deferred();
    const codexStarted = deferred();
    const claudeCatalog = deferred<unknown>();
    const codexCatalog = deferred<unknown>();
    mockGetClaudeModels.mockImplementation(() => {
      claudeStarted.resolve();
      return claudeCatalog.promise;
    });
    mockGetCodexModels.mockImplementation(() => {
      codexStarted.resolve();
      return codexCatalog.promise;
    });

    const providerOptions = createCaller().getProviderOptions();
    await Promise.all([claudeStarted.promise, codexStarted.promise]);
    expect(mockGetClaudeModels).toHaveBeenCalledTimes(1);
    expect(mockGetCodexModels).toHaveBeenCalledTimes(1);

    claudeCatalog.resolve([{ id: 'default', displayName: 'Default', description: null }]);
    codexCatalog.resolve([
      {
        id: 'gpt-5-codex',
        displayName: 'GPT-5 Codex',
        description: null,
        supportedReasoningEfforts: [],
      },
    ]);
    await providerOptions;
  });

  it('tests custom command and validates command format', async () => {
    mockExecCommand.mockResolvedValue({ code: 0, stdout: '', stderr: '' });
    const caller = createCaller();

    await expect(caller.testCustomCommand({ customCommand: 'echo {workspace}' })).resolves.toEqual({
      success: true,
      message: 'Command executed successfully',
    });
    expect(mockExecCommand).toHaveBeenCalled();

    await expect(caller.testCustomCommand({ customCommand: 'echo nope' })).rejects.toThrow(
      'Command must include {workspace} placeholder'
    );

    await expect(
      caller.testCustomCommand({ customCommand: 'echo {workspace}; rm -rf /' })
    ).rejects.toThrow('Command contains invalid shell metacharacters');

    mockExecCommand.mockRejectedValueOnce(new Error('spawn failed'));
    await expect(caller.testCustomCommand({ customCommand: 'echo {workspace}' })).rejects.toThrow(
      'Command failed: spawn failed'
    );

    mockExecCommand.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' });
    await expect(caller.testCustomCommand({ customCommand: 'echo {workspace}' })).rejects.toThrow(
      'Command failed: exited with code 1'
    );

    mockExecCommand.mockResolvedValueOnce({
      code: 127,
      stdout: '',
      stderr: `  myide: not found\n${'x'.repeat(1000)}`,
    });
    // stderr is trimmed and capped at 500 characters ("myide: not found\n" + 483 x's).
    await expect(caller.testCustomCommand({ customCommand: 'echo {workspace}' })).rejects.toThrow(
      /^Command failed: exited with code 127: myide: not found\nx{483}$/
    );

    mockExecCommand.mockResolvedValueOnce({
      code: 0,
      stdout: '',
      stderr: 'echo timed out after 300000ms',
      timedOut: true,
    });
    await expect(caller.testCustomCommand({ customCommand: 'echo {workspace}' })).rejects.toThrow(
      'Command failed: timed out: echo timed out after 300000ms'
    );
  });

  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '203.0.113.10', isLocal: false, origin: 'http://localhost:3000' },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
  ])('rejects custom command execution from untrusted callers: %j', async (requestTrust) => {
    mockExecCommand.mockResolvedValue({ code: 0, stdout: '', stderr: '' });

    await expect(
      createCaller(requestTrust).testCustomCommand({ customCommand: 'echo {workspace}' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockExecCommand).not.toHaveBeenCalled();
  });

  it.each([
    { remoteAddress: '127.0.0.1', isLocal: true },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'http://localhost:3000' },
    { remoteAddress: '::1', isLocal: true, origin: 'http://localhost:3000' },
  ])('allows custom command execution from trusted local callers: %j', async (requestTrust) => {
    mockExecCommand.mockResolvedValue({ code: 0, stdout: '', stderr: '' });

    await expect(
      createCaller(requestTrust).testCustomCommand({ customCommand: 'echo {workspace}' })
    ).resolves.toEqual({ success: true, message: 'Command executed successfully' });
    expect(mockExecCommand).toHaveBeenCalledExactlyOnceWith('echo', [process.cwd()]);
  });

  it('gets and updates workspace order', async () => {
    mockGetWorkspaceOrder.mockResolvedValue(['w2', 'w1']);
    mockUpdateWorkspaceOrder.mockResolvedValue(undefined);

    const caller = createCaller();
    await expect(caller.getWorkspaceOrder({ projectId: 'p1' })).resolves.toEqual(['w2', 'w1']);
    await expect(
      caller.updateWorkspaceOrder({ projectId: 'p1', workspaceIds: ['w1', 'w2'] })
    ).resolves.toEqual({ success: true });

    expect(mockUpdateWorkspaceOrder).toHaveBeenCalledWith('p1', ['w1', 'w2']);
  });
});
