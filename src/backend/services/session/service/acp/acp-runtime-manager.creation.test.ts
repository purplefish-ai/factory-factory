import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type AcpRuntimeManager,
  createManagerTestHarness,
  mockInitialize,
  mockNewSession,
  mockSpawn,
  setupSuccessfulSpawn,
} from './acp-runtime-manager.test-harness';
import {
  codexOptions,
  createMockChildProcess,
  createTestClient,
  defaultConfigOptions,
  defaultContext,
  defaultHandlers,
  defaultOptions,
  exitChildAfterSigterm,
} from './acp-runtime-manager.test-helpers';

describe('AcpRuntimeManager', () => {
  let manager: AcpRuntimeManager;

  beforeEach(() => {
    ({ manager } = createManagerTestHarness());
  });

  describe('getOrCreateClient', () => {
    it('rejects before spawn when workingDir is empty', async () => {
      await expect(
        manager.getOrCreateClient(
          'session-empty-cwd',
          { ...defaultOptions(), workingDir: '' },
          defaultHandlers(),
          defaultContext()
        )
      ).rejects.toThrow('ACP working directory is required before spawning adapter process');

      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('rejects before spawn when workingDir is whitespace only', async () => {
      await expect(
        manager.getOrCreateClient(
          'session-whitespace-cwd',
          { ...defaultOptions(), workingDir: '   ' },
          defaultHandlers(),
          defaultContext()
        )
      ).rejects.toThrow('ACP working directory is required before spawning adapter process');

      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('spawns the adapter leading its own process group, wires streams, initializes, creates session, returns handle', async () => {
      setupSuccessfulSpawn();

      const handle = await createTestClient(manager);

      // Verify spawn was called with correct args
      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const spawnArgs = mockSpawn.mock.calls[0]!;
      expect(spawnArgs[0]).toBe(process.execPath);
      expect(spawnArgs[1]).toEqual([
        expect.stringMatching(/@agentclientprotocol[/\\]claude-agent-acp[/\\]/),
      ]);
      expect(spawnArgs[2]).toMatchObject({
        cwd: tmpdir(),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });

      // Verify initialize was called
      expect(mockInitialize).toHaveBeenCalledTimes(1);
      expect(mockInitialize).toHaveBeenCalledWith(
        expect.objectContaining({
          protocolVersion: 1,
          clientCapabilities: {
            plan: {},
            session: { compaction: {}, notices: {} },
            subagents: {},
            elicitation: { form: {}, url: {} },
            _meta: {
              terminal_output_delta: true,
              jetbrains: {
                air: {
                  version: 1,
                  capabilities: ['asyncTasks', 'sessionFailure', 'loadReplayEnd'],
                },
              },
            },
          },
          clientInfo: expect.objectContaining({
            name: 'factory-factory',
          }),
        })
      );

      // Verify newSession was called
      expect(mockNewSession).toHaveBeenCalledTimes(1);
      expect(mockNewSession).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: tmpdir(),
          mcpServers: [],
        })
      );

      // Verify handle state
      expect(handle.providerSessionId).toBe('provider-session-123');
      expect(handle.agentCapabilities).toEqual({ loadSession: {} });
      expect(handle.isPromptInFlight).toBe(false);
      expect(handle.isRunning()).toBe(true);
      expect(handle.getPid()).toBe(12_345);
      expect(handle.processGroup).toBe(process.platform === 'win32' ? undefined : 12_345);
    });

    it('spawns CODEX using the published upstream adapter and bundled runtime', async () => {
      setupSuccessfulSpawn();

      await manager.getOrCreateClient(
        'session-1',
        codexOptions(),
        defaultHandlers(),
        defaultContext()
      );

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const spawnArgs = mockSpawn.mock.calls[0]!;
      expect(spawnArgs[0]).toBe(process.execPath);
      expect(spawnArgs[1]).toEqual([
        '--import',
        new URL('./codex-hook-relay.mjs', import.meta.url).href,
        expect.stringMatching(/@agentclientprotocol[/\\]codex-acp[/\\]/),
      ]);
      expect((spawnArgs[2] as { env?: Record<string, string> }).env?.DOTENV_CONFIG_QUIET).toBe(
        'true'
      );
      expect(spawnArgs[2]).toMatchObject({
        env: { ELECTRON_RUN_AS_NODE: '1', DISABLE_MCP_CONFIG_FILTERING: 'true' },
      });
      expect(spawnArgs[2]).toMatchObject({
        cwd: tmpdir(),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    });

    it('resolves the upstream CODEX package when cwd is outside the repo', async () => {
      setupSuccessfulSpawn();
      const originalCwd = process.cwd();
      process.chdir(tmpdir());

      try {
        await manager.getOrCreateClient(
          'session-1',
          codexOptions(),
          defaultHandlers(),
          defaultContext()
        );
      } finally {
        process.chdir(originalCwd);
      }

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const spawnArgs = mockSpawn.mock.calls[0]!;
      expect(spawnArgs[0]).toBe(process.execPath);
      expect(spawnArgs[1]).toEqual([
        '--import',
        new URL('./codex-hook-relay.mjs', import.meta.url).href,
        expect.stringMatching(/@agentclientprotocol[/\\]codex-acp[/\\]/),
      ]);
    });

    it('rejects cleanly when ACP binary spawn fails (ENOENT)', async () => {
      const child = createMockChildProcess();
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockImplementation(
        () =>
          new Promise(() => {
            // Intentionally unresolved so startup failure wins Promise.race.
          })
      );

      vi.useFakeTimers();

      try {
        const handlers = defaultHandlers();
        const createResult = manager
          .getOrCreateClient('session-1', defaultOptions(), handlers, defaultContext())
          .then(
            (handle) => ({ handle }),
            (error: unknown) => ({ error })
          );
        let creationSettled = false;
        void createResult.then(() => {
          creationSettled = true;
        });

        await vi.advanceTimersByTimeAsync(0);
        expect(mockSpawn).toHaveBeenCalledTimes(1);

        const spawnError = Object.assign(new Error('spawn claude-agent-acp ENOENT'), {
          code: 'ENOENT',
        });
        child.emit('error', spawnError);
        await vi.advanceTimersByTimeAsync(0);
        expect(child.kill).toHaveBeenCalledWith('SIGTERM');

        child.emit('close', -2, null);
        await vi.advanceTimersByTimeAsync(0);

        expect(creationSettled).toBe(true);
        await expect(createResult).resolves.toMatchObject({
          error: {
            message: expect.stringMatching(
              /Failed to spawn ACP adapter ".*": spawn claude-agent-acp ENOENT/
            ),
          },
        });
        expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
        expect(handlers.onRuntimeError).toHaveBeenCalledWith({
          sessionId: 'session-1',
          error: spawnError,
          incarnationId: expect.any(String),
          purpose: 'active',
        });
      } finally {
        await vi.advanceTimersByTimeAsync(5000);
        vi.useRealTimers();
      }
    });

    it('allows the subprocess to exit during the SIGTERM grace period after initialization fails', async () => {
      const child = createMockChildProcess();
      exitChildAfterSigterm(child);
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockRejectedValue(new Error('handshake failed'));

      await expect(createTestClient(manager)).rejects.toThrow('handshake failed');

      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
      expect(mockNewSession).not.toHaveBeenCalled();
    });

    it('does not signal a subprocess that already terminated from a signal', async () => {
      const child = createMockChildProcess();
      child.signalCode = 'SIGTERM';
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockRejectedValue(new Error('handshake failed'));
      vi.useFakeTimers();

      try {
        const creationPromise = createTestClient(manager);
        const creationRejection = creationPromise.catch((error: unknown) => error);

        await vi.advanceTimersByTimeAsync(5000);
        await expect(creationRejection).resolves.toMatchObject({ message: 'handshake failed' });
        expect(child.kill).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('escalates failed initialization cleanup to SIGKILL after the grace period', async () => {
      const child = createMockChildProcess();
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockRejectedValue(new Error('handshake failed'));
      vi.useFakeTimers();

      try {
        const creationPromise = createTestClient(manager);
        const creationRejection = creationPromise.catch((error: unknown) => error);

        await vi.advanceTimersByTimeAsync(0);
        expect(child.kill).toHaveBeenCalledWith('SIGTERM');
        expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');

        await vi.advanceTimersByTimeAsync(4999);
        expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');

        await vi.advanceTimersByTimeAsync(1);
        await expect(creationRejection).resolves.toMatchObject({ message: 'handshake failed' });
        expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      } finally {
        vi.useRealTimers();
      }
    });

    it('times out when ACP initialize handshake never resolves', async () => {
      manager.setAcpStartupTimeoutMs(20);

      const child = createMockChildProcess();
      exitChildAfterSigterm(child);
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockImplementation(
        () =>
          new Promise(() => {
            // Keep unresolved to trigger startup timeout.
          })
      );

      await expect(
        manager.getOrCreateClient(
          'session-timeout-init',
          defaultOptions(),
          defaultHandlers(),
          defaultContext()
        )
      ).rejects.toThrow('ACP initialize handshake timed out');

      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
    });

    it('times out when ACP session creation never resolves', async () => {
      manager.setAcpSessionCreationTimeoutMs(20);

      const child = createMockChildProcess();
      exitChildAfterSigterm(child);
      mockSpawn.mockReturnValue(child);
      mockInitialize.mockResolvedValue({
        protocolVersion: 1,
        agentCapabilities: { loadSession: {} },
        agentInfo: { name: 'claude-agent-acp' },
      });
      mockNewSession.mockImplementation(
        () =>
          new Promise(() => {
            // Keep unresolved to trigger startup timeout.
          })
      );

      await expect(
        manager.getOrCreateClient(
          'session-timeout-new-session',
          defaultOptions(),
          defaultHandlers(),
          defaultContext()
        )
      ).rejects.toThrow('ACP session creation timed out');

      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
    });

    it('returns existing handle if session already exists and is running', async () => {
      setupSuccessfulSpawn();

      const handle1 = await createTestClient(manager);
      const handle2 = await createTestClient(manager);

      expect(handle1).toBe(handle2);
      expect(mockSpawn).toHaveBeenCalledTimes(1);
    });

    it('deduplicates concurrent creation for same sessionId', async () => {
      const child = createMockChildProcess();
      mockSpawn.mockReturnValue(child);

      let resolveInit!: (value: unknown) => void;
      mockInitialize.mockReturnValue(
        new Promise((resolve) => {
          resolveInit = resolve;
        })
      );
      mockNewSession.mockResolvedValue({
        sessionId: 'provider-session-123',
        configOptions: defaultConfigOptions(),
      });

      const first = createTestClient(manager);
      const second = createTestClient(manager);

      // Let microtasks process
      await new Promise((r) => setTimeout(r, 10));

      resolveInit({
        protocolVersion: 1,
        agentCapabilities: {},
        agentInfo: { name: 'test' },
      });

      const [h1, h2] = await Promise.all([first, second]);

      expect(h1).toBe(h2);
      expect(mockSpawn).toHaveBeenCalledTimes(1);
    });

    it('calls onSessionId handler with provider session ID', async () => {
      setupSuccessfulSpawn();
      const handlers = defaultHandlers();

      await manager.getOrCreateClient('session-1', defaultOptions(), handlers, defaultContext());

      expect(handlers.onSessionId).toHaveBeenCalledWith('session-1', 'provider-session-123');
    });

    it('calls onClientCreated callback when set', async () => {
      setupSuccessfulSpawn();
      const callback = vi.fn();
      manager.setOnClientCreated(callback);

      const handle = await createTestClient(manager);

      expect(callback).toHaveBeenCalledWith('session-1', handle, defaultContext());
    });

    it('stores config options returned by ACP newSession', async () => {
      setupSuccessfulSpawn();
      const expectedConfigOptions = [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: 'sonnet',
          options: [
            { value: 'sonnet', name: 'Sonnet' },
            { value: 'opus', name: 'Opus' },
          ],
        },
        {
          id: 'mode',
          name: 'Mode',
          type: 'select',
          category: 'mode',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'plan', name: 'Plan' },
          ],
        },
      ];
      mockNewSession.mockResolvedValueOnce({
        sessionId: 'provider-session-123',
        configOptions: expectedConfigOptions,
      });
      const handle = await createTestClient(manager);

      expect(handle.configOptions).toEqual(expectedConfigOptions);
    });

    it('fails fast when ACP newSession omits configOptions', async () => {
      const child = setupSuccessfulSpawn();
      exitChildAfterSigterm(child);
      mockNewSession.mockResolvedValueOnce({
        sessionId: 'provider-session-123',
      });

      await expect(createTestClient(manager)).rejects.toThrow(
        'did not include required configOptions'
      );
    });

    it('derives required config options from models/modes when newSession omits configOptions', async () => {
      setupSuccessfulSpawn();
      mockNewSession.mockResolvedValueOnce({
        sessionId: 'provider-session-123',
        models: {
          availableModels: [
            { modelId: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
            { modelId: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
          ],
          currentModelId: 'claude-opus-4-6',
        },
        modes: {
          availableModes: [
            { id: 'default', name: 'Default' },
            { id: 'plan', name: 'Plan' },
          ],
          currentModeId: 'default',
        },
      });

      const handle = await createTestClient(manager);

      const modelOption = handle.configOptions
        .filter((option) => option.type === 'select')
        .find((option) => option.category === 'model');
      const modeOption = handle.configOptions
        .filter((option) => option.type === 'select')
        .find((option) => option.category === 'mode');

      expect(modelOption).toMatchObject({
        id: 'model',
        currentValue: 'claude-opus-4-6',
      });
      expect(modelOption?.options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'claude-opus-4-6', name: 'Claude Opus 4.6' }),
          expect.objectContaining({ value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }),
        ])
      );
      expect(modeOption).toMatchObject({
        id: 'mode',
        currentValue: 'default',
      });
      expect(modeOption?.options).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ value: 'default', name: 'Default' }),
          expect.objectContaining({ value: 'plan', name: 'Plan' }),
        ])
      );
    });

    it('fails fast when ACP newSession omits required model/mode categories', async () => {
      const child = setupSuccessfulSpawn();
      exitChildAfterSigterm(child);
      mockNewSession.mockResolvedValueOnce({
        sessionId: 'provider-session-123',
        configOptions: [
          {
            id: 'reasoning_effort',
            name: 'Reasoning Effort',
            type: 'select',
            category: 'thought_level',
            currentValue: 'medium',
            options: [{ value: 'medium', name: 'Medium' }],
          },
        ],
      });

      await expect(createTestClient(manager)).rejects.toThrow(
        'missing required config option categories: model, mode'
      );
    });

    it('uses model family name for Claude default model labels in configOptions', async () => {
      setupSuccessfulSpawn();
      mockNewSession.mockResolvedValueOnce({
        sessionId: 'provider-session-123',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            category: 'model',
            currentValue: 'default',
            options: [
              {
                value: 'default',
                name: 'Default (recommended)',
                description: 'Opus 4.6 · best for complex tasks',
              },
              { value: 'sonnet', name: 'Sonnet 4.5' },
            ],
          },
          {
            id: 'mode',
            name: 'Mode',
            type: 'select',
            category: 'mode',
            currentValue: 'default',
            options: [
              { value: 'default', name: 'Default' },
              { value: 'plan', name: 'Plan' },
            ],
          },
        ],
      });

      const handle = await createTestClient(manager);
      const modelOption = handle.configOptions
        .filter((option) => option.type === 'select')
        .find((option) => option.id === 'model');
      const defaultEntry = modelOption?.options.find(
        (option) => 'value' in option && option.value === 'default'
      );
      expect(defaultEntry).toMatchObject({ value: 'default', name: 'Default — Opus 4.6' });
    });
  });
});
