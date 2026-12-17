import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionStoreRegistry } from '@/backend/services/session/service/store/session-store-registry';
import type { ChatMessage } from '@/shared/acp-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { deferred } from '@/test-utils/deferred';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  loadClaudeSessionHistory: vi.fn(),
  loadCodexSessionHistory: vi.fn(),
  hydrateLifecycleEvents: vi.fn(),
  getRuntimeSnapshot: vi.fn(),
  getSessionConfigProjection: vi.fn(),
  prepareLoad: vi.fn(),
  emitDelta: vi.fn(),
  getTranscriptSnapshot: vi.fn(),
  isHistoryHydrated: vi.fn(),
  getHistoryHydrationSource: vi.fn(),
  canAttemptHistoryHydration: vi.fn(),
  setHistoryRetryAt: vi.fn(),
  clearHistoryRetryCooldown: vi.fn(),
  markHistoryHydrated: vi.fn(),
  replaceTranscript: vi.fn(),
  consumeInitialMessage: vi.fn(),
  enqueue: vi.fn(),
  getCachedCommands: vi.fn(),
  tryDispatchNextMessage: vi.fn(),
}));

vi.mock('@/backend/services/session/resources/agent-session.accessor', () => ({
  agentSessionAccessor: {
    findById: mocks.findById,
  },
}));

vi.mock('@/backend/services/session/service/data/session-history-loader.service', () => ({
  claudeSessionHistoryLoaderService: {
    loadSessionHistory: mocks.loadClaudeSessionHistory,
  },
}));

vi.mock('@/backend/services/session/service/data/codex-session-history-loader.service', () => ({
  codexSessionHistoryLoaderService: {
    loadSessionHistory: mocks.loadCodexSessionHistory,
  },
}));

vi.mock('@/backend/services/session/service/composition/session-core-services', () => ({
  sessionLifecycleService: {
    getRuntimeSnapshot: mocks.getRuntimeSnapshot,
  },
  sessionLifecycleEventService: {
    hydrate: mocks.hydrateLifecycleEvents,
  },
  sessionConfigService: {
    reader: { getSessionConfigProjection: mocks.getSessionConfigProjection },
  },
}));

vi.mock('@/backend/services/session/service/store/session-domain.service', () => ({
  sessionDomainService: {
    prepareLoad: mocks.prepareLoad,
    finishLoad: vi.fn(),
    emitDelta: mocks.emitDelta,
    createProviderHistoryFence: () => () => true,
    getTranscriptSnapshot: mocks.getTranscriptSnapshot,
    getRuntimeSnapshot: mocks.getRuntimeSnapshot,
    isHistoryHydrated: mocks.isHistoryHydrated,
    getHistoryHydrationSource: mocks.getHistoryHydrationSource,
    canAttemptHistoryHydration: mocks.canAttemptHistoryHydration,
    setHistoryRetryAt: mocks.setHistoryRetryAt,
    clearHistoryRetryCooldown: mocks.clearHistoryRetryCooldown,
    markHistoryHydrated: mocks.markHistoryHydrated,
    replaceTranscript: mocks.replaceTranscript,
    consumeInitialMessage: mocks.consumeInitialMessage,
    enqueue: mocks.enqueue,
  },
}));

vi.mock('@/backend/services/session/service/store/slash-command-cache.service', () => ({
  slashCommandCacheService: {
    getCachedCommands: mocks.getCachedCommands,
  },
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { createLoadSessionTestHandler } from './load-session.test-helpers';

const codexHistoryFile =
  '/tmp/.codex/sessions/2026/02/14/rollout-2026-02-14T00-00-00-codex-provider-session-1.jsonl';

const expectedHistoryRead = (providerSessionId: string) => ({
  providerSessionId,
  workingDir: '/tmp/worktree',
  isCurrent: expect.any(Function),
  reuse: expect.any(Function),
});

function mockHistorySession(
  provider: 'CLAUDE' | 'CODEX',
  providerSessionId: string | null,
  snapshot?: { provider: 'CLAUDE' | 'CODEX'; providerSessionId: string }
) {
  mocks.findById.mockResolvedValue({
    provider,
    status: 'IDLE',
    model: provider === 'CLAUDE' ? 'claude-sonnet-4-5' : 'gpt-5.3-codex',
    providerSessionId,
    providerMetadata: snapshot
      ? {
          acpConfigSnapshot: {
            ...snapshot,
            capturedAt: '2026-02-14T00:00:00.000Z',
            configOptions: [],
          },
        }
      : undefined,
    workspace: { status: 'READY', worktreePath: '/tmp/worktree' },
  });
  mocks.isHistoryHydrated.mockReturnValue(false);
}

function mockNewClaudeSession(worktreePath = '/tmp/worktree') {
  mocks.findById.mockResolvedValue({
    provider: 'CLAUDE',
    status: 'IDLE',
    model: 'claude-sonnet-4-5',
    workspace: { status: 'READY', worktreePath },
    providerSessionId: null,
    providerProjectPath: null,
  });
}

function mockRunningCodexSession() {
  mocks.findById.mockResolvedValue({
    provider: 'CODEX',
    status: 'RUNNING',
    model: 'gpt-5.3-codex',
    providerSessionId: 'codex-provider-session-1',
    workspace: { status: 'READY', worktreePath: '/tmp/worktree' },
  });
}

function transcriptAroundTool(): ChatMessage[] {
  return [
    {
      id: 'existing-user',
      source: 'user',
      text: 'start',
      timestamp: '2026-02-14T00:00:00.000Z',
      order: 0,
    },
    {
      id: 'existing-assistant-1',
      source: 'agent',
      message: {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'before tool' }] },
      },
      timestamp: '2026-02-14T00:00:01.000Z',
      order: 1,
    },
    {
      id: 'existing-assistant-2',
      source: 'agent',
      message: {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'after tool' }] },
      },
      timestamp: '2026-02-14T00:00:04.000Z',
      order: 2,
    },
  ];
}

function liveToolCall() {
  return {
    id: 'existing-tool',
    source: 'agent',
    message: {
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'call-present',
          name: 'exec_command',
          input: { cmd: 'pwd' },
        },
      },
    },
    timestamp: '2026-02-14T00:00:02.000Z',
    order: 0,
  };
}

function capturedToolHistory() {
  return [
    {
      type: 'tool_use',
      content: '',
      timestamp: '2026-02-14T00:00:02.000Z',
      toolName: 'exec_command',
      toolId: 'call-present',
      toolInput: { cmd: 'pwd' },
    },
    {
      type: 'tool_result',
      content: 'ok',
      timestamp: '2026-02-14T00:00:03.000Z',
      toolId: 'call-present',
    },
  ];
}

function backfilledTool(result: { content: string; is_error?: boolean }) {
  return expect.arrayContaining([
    expect.objectContaining({
      source: 'agent',
      message: expect.objectContaining({
        type: 'stream_event',
        event: expect.objectContaining({
          content_block: expect.objectContaining({
            type: 'tool_use',
            id: 'call-missing',
            name: 'exec_command',
          }),
        }),
      }),
    }),
    expect.objectContaining({
      source: 'agent',
      message: expect.objectContaining({
        type: 'user',
        message: expect.objectContaining({
          content: expect.arrayContaining([
            expect.objectContaining({
              type: 'tool_result',
              tool_use_id: 'call-missing',
              ...result,
            }),
          ]),
        }),
      }),
    }),
  ]);
}

describe('load application history hydration', () => {
  const tempDirs: string[] = [];
  let handler: ReturnType<typeof createLoadSessionTestHandler>;
  function loadSession(sessionId: string, loadRequestId?: string) {
    return handler({ sessionId, message: { type: 'load_session', loadRequestId } });
  }

  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    handler = createLoadSessionTestHandler({
      tryDispatchNextMessage: mocks.tryDispatchNextMessage,
    });
    const registry = new SessionStoreRegistry();
    mocks.canAttemptHistoryHydration.mockImplementation(
      registry.canAttemptHistoryHydration.bind(registry)
    );
    mocks.setHistoryRetryAt.mockImplementation(registry.setHistoryRetryAt.bind(registry));
    mocks.clearHistoryRetryCooldown.mockImplementation(
      registry.clearHistoryRetryCooldown.bind(registry)
    );
    mocks.prepareLoad.mockImplementation((_id, runtime) => ({
      replayEvents: [],
      sessionRuntime: runtime,
    }));
    mocks.getRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'stopped',
      activity: 'IDLE',
      updatedAt: '2026-02-14T00:00:00.000Z',
    });
    mocks.getSessionConfigProjection.mockResolvedValue({
      currentProjection: () => ({
        capabilities: EMPTY_CHAT_BAR_CAPABILITIES,
        configOptions: [],
      }),
    });
    mocks.getCachedCommands.mockResolvedValue(null);
    mocks.getTranscriptSnapshot.mockReturnValue([]);
    mocks.isHistoryHydrated.mockReturnValue(true);
    mocks.getHistoryHydrationSource.mockReturnValue(undefined);
    mocks.consumeInitialMessage.mockReturnValue(null);
    mocks.enqueue.mockReturnValue({ position: 0 });
    mocks.loadClaudeSessionHistory.mockResolvedValue({ status: 'not_found' });
    mocks.loadCodexSessionHistory.mockResolvedValue({ status: 'not_found' });
  });

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      provider: 'CLAUDE',
      providerSessionId: 'provider-session-1',
      sessionId: 'session-1',
      loader: mocks.loadClaudeSessionHistory,
      filePath: '/tmp/.claude/projects/-tmp-worktree/provider-session-1.jsonl',
      requestId: 'load-1',
      text: 'hello',
    },
    {
      provider: 'CODEX',
      providerSessionId: 'codex-provider-session-1',
      sessionId: 'session-codex-1',
      loader: mocks.loadCodexSessionHistory,
      filePath: codexHistoryFile,
      requestId: 'load-codex-1',
      text: 'hello from codex',
    },
  ] as const)(
    'hydrates $provider transcript from JSONL history',
    async ({ provider, providerSessionId, sessionId, loader, filePath, requestId, text }) => {
      mockHistorySession(provider, providerSessionId);
      loader.mockResolvedValue({
        status: 'loaded',
        filePath,
        history: [{ type: 'user', content: text, timestamp: '2026-02-14T00:00:00.000Z' }],
      });
      await loadSession(sessionId, requestId);
      expect(loader).toHaveBeenCalledWith(expectedHistoryRead(providerSessionId));
      expect(mocks.replaceTranscript).toHaveBeenCalledWith(
        sessionId,
        expect.arrayContaining([expect.objectContaining({ source: 'user', text })]),
        { historySource: 'jsonl' }
      );
      expect(mocks.prepareLoad).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ processState: 'stopped' })
      );
    }
  );

  it('hydrates lifecycle events after provider history and before replay', async () => {
    mockHistorySession('CLAUDE', 'provider-session-1');

    await loadSession('session-1');

    const hydrateProviderHistoryInvocation =
      mocks.loadClaudeSessionHistory.mock.invocationCallOrder[0];
    const hydrateLifecycleEventsInvocation =
      mocks.hydrateLifecycleEvents.mock.invocationCallOrder[0];
    const prepareLoadInvocation = mocks.prepareLoad.mock.invocationCallOrder[0];

    expect(hydrateProviderHistoryInvocation).toBeLessThan(hydrateLifecycleEventsInvocation!);
    expect(hydrateLifecycleEventsInvocation).toBeLessThan(prepareLoadInvocation!);
    expect(mocks.hydrateLifecycleEvents).toHaveBeenCalledWith('session-1');
  });

  it('does not replace transcript when messages arrive while history load is in flight', async () => {
    mockHistorySession('CLAUDE', 'provider-session-race');

    const reading = deferred();
    const historyLoad = deferred<Awaited<ReturnType<typeof mocks.loadClaudeSessionHistory>>>();
    mocks.loadClaudeSessionHistory.mockImplementationOnce(() => {
      reading.resolve();
      return historyLoad.promise;
    });

    const pendingHandle = loadSession('session-race-1');

    await reading.promise;
    expect(mocks.loadClaudeSessionHistory).toHaveBeenCalledTimes(1);
    mocks.getTranscriptSnapshot.mockReturnValue([
      {
        id: 'msg-during-load',
        source: 'user',
        text: 'arrived while loading',
        timestamp: '2026-02-14T00:00:10.000Z',
      },
    ]);

    historyLoad.resolve({
      status: 'loaded',
      filePath: '/tmp/.claude/projects/-tmp-worktree/provider-session-race.jsonl',
      history: [
        {
          type: 'assistant',
          content: 'historical reply',
          timestamp: '2026-02-14T00:00:00.000Z',
        },
      ],
    });

    await pendingHandle;

    expect(mocks.replaceTranscript).not.toHaveBeenCalled();
    expect(mocks.markHistoryHydrated).toHaveBeenCalledWith('session-race-1', 'none');
  });

  it('keeps Claude history eligible for retry when the JSONL file is not found', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-14T00:00:00.000Z'));
    mockHistorySession('CLAUDE', 'provider-session-1');
    mocks.loadClaudeSessionHistory.mockResolvedValue({ status: 'not_found' });

    await loadSession('session-1');

    expect(mocks.markHistoryHydrated).not.toHaveBeenCalled();
    expect(mocks.setHistoryRetryAt).toHaveBeenCalledWith(
      'session-1',
      new Date('2026-02-14T00:00:30.000Z').getTime()
    );
  });

  it('does not mark history hydrated when JSONL read fails', async () => {
    mockHistorySession('CLAUDE', 'provider-session-1');
    mocks.loadClaudeSessionHistory.mockResolvedValue({
      status: 'error',
      reason: 'read_failed',
      filePath: '/tmp/.claude/projects/-tmp-worktree/provider-session-1.jsonl',
    });

    await loadSession('session-1');

    expect(mocks.markHistoryHydrated).not.toHaveBeenCalled();
    expect(mocks.replaceTranscript).not.toHaveBeenCalled();
  });

  it.each(['CLAUDE', 'CODEX'] as const)(
    'retries full %s history hydration when the failed attempt left lifecycle-only rows',
    async (provider) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-14T00:00:00.000Z'));
      try {
        const sessionId = `session-${provider.toLowerCase()}-lifecycle-retry`;
        const providerSessionId = `provider-${provider.toLowerCase()}-lifecycle-retry`;
        const lifecycleMessage: ChatMessage = {
          id: 'session-lifecycle:event-1',
          source: 'agent',
          timestamp: '2026-02-14T00:00:05.000Z',
          order: 0,
          message: {
            type: 'session_lifecycle',
            lifecycle: {
              eventId: 'event-1',
              kind: 'TURN_INTERRUPTED',
              reason: 'PROVIDER_ERROR',
              message: 'Turn stopped: the provider returned an error.',
              timestamp: '2026-02-14T00:00:05.000Z',
            },
          },
        };
        let transcript: ChatMessage[] = [];
        mocks.getTranscriptSnapshot.mockImplementation(() => transcript);
        mocks.hydrateLifecycleEvents.mockImplementation(() => {
          if (transcript.length === 0) {
            transcript = [lifecycleMessage];
          }
          return Promise.resolve();
        });
        mocks.replaceTranscript.mockImplementation(
          (_loadedSessionId: string, nextTranscript: ChatMessage[]) => {
            transcript = nextTranscript;
          }
        );
        mockHistorySession(provider, providerSessionId);
        const loader =
          provider === 'CLAUDE' ? mocks.loadClaudeSessionHistory : mocks.loadCodexSessionHistory;
        loader.mockResolvedValueOnce({ status: 'not_found' }).mockResolvedValueOnce({
          status: 'loaded',
          filePath: `/tmp/${providerSessionId}.jsonl`,
          history: [
            {
              type: 'user',
              content: 'Recovered provider history',
              timestamp: '2026-02-14T00:00:00.000Z',
            },
          ],
        });

        await loadSession(sessionId);
        vi.advanceTimersByTime(30_001);
        await loadSession(sessionId);

        expect(loader).toHaveBeenCalledTimes(2);
        expect(mocks.replaceTranscript).toHaveBeenCalledWith(
          sessionId,
          expect.arrayContaining([
            expect.objectContaining({
              source: 'user',
              text: 'Recovered provider history',
            }),
            expect.objectContaining({ id: 'session-lifecycle:event-1' }),
          ]),
          { historySource: 'jsonl' }
        );
        expect(mocks.markHistoryHydrated).not.toHaveBeenCalledWith(sessionId, 'none');
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('throttles repeated Claude history reads after read failures', async () => {
    vi.useFakeTimers();
    mockHistorySession('CLAUDE', 'provider-session-1');
    mocks.loadClaudeSessionHistory.mockResolvedValue({
      status: 'error',
      reason: 'read_failed',
      filePath: '/tmp/.claude/projects/-tmp-worktree/provider-session-1.jsonl',
    });

    await loadSession('session-retry-1');
    await loadSession('session-retry-1');

    expect(mocks.loadClaudeSessionHistory).toHaveBeenCalledTimes(1);
    expect(mocks.markHistoryHydrated).not.toHaveBeenCalled();
  });

  it('does not initialize CODEX sessions on passive load', async () => {
    mocks.findById.mockResolvedValue({
      provider: 'CODEX',
      status: 'IDLE',
      workspace: { status: 'READY', worktreePath: '/tmp/worktree' },
      providerSessionId: null,
      providerProjectPath: null,
    });

    await loadSession('session-1');

    expect(mocks.loadClaudeSessionHistory).not.toHaveBeenCalled();
    expect(mocks.loadCodexSessionHistory).not.toHaveBeenCalled();
    expect(mocks.markHistoryHydrated).not.toHaveBeenCalled();
  });

  it('hydrates CODEX transcript using metadata providerSessionId when column is null', async () => {
    mockHistorySession('CODEX', null, {
      provider: 'CODEX',
      providerSessionId: 'codex-provider-session-from-metadata',
    });
    mocks.loadCodexSessionHistory.mockResolvedValue({
      status: 'loaded',
      filePath:
        '/tmp/.codex/sessions/2026/02/14/rollout-2026-02-14T00-00-00-codex-provider-session-from-metadata.jsonl',
      history: [
        {
          type: 'user',
          content: 'recovered from metadata id',
          timestamp: '2026-02-14T00:00:00.000Z',
        },
      ],
    });

    await loadSession('session-codex-metadata-id');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledWith(
      expectedHistoryRead('codex-provider-session-from-metadata')
    );
    expect(mocks.replaceTranscript).toHaveBeenCalledWith(
      'session-codex-metadata-id',
      expect.arrayContaining([
        expect.objectContaining({
          source: 'user',
          text: 'recovered from metadata id',
        }),
      ]),
      { historySource: 'jsonl' }
    );
    expect(mocks.markHistoryHydrated).not.toHaveBeenCalledWith('session-codex-metadata-id', 'none');
  });

  it.each([
    { column: '', expected: 'codex-provider-session-from-metadata' },
    { column: 'codex-provider-session-column', expected: 'codex-provider-session-column' },
  ])(
    'resolves the CODEX session ID with column "$column" before falling back to metadata',
    async ({ column, expected }) => {
      mockHistorySession('CODEX', column, {
        provider: 'CODEX',
        providerSessionId: 'codex-provider-session-from-metadata',
      });
      await loadSession('session-codex-column-id');
      expect(mocks.loadCodexSessionHistory).toHaveBeenCalledWith(expectedHistoryRead(expected));
    }
  );

  it('ignores metadata providerSessionId when snapshot provider differs', async () => {
    mockHistorySession('CODEX', null, {
      provider: 'CLAUDE',
      providerSessionId: 'claude-provider-session-from-metadata',
    });

    await loadSession('session-codex-mismatched-metadata-id');

    expect(mocks.loadCodexSessionHistory).not.toHaveBeenCalled();
    expect(mocks.markHistoryHydrated).toHaveBeenCalledWith(
      'session-codex-mismatched-metadata-id',
      'none'
    );
  });

  it('backfills missing CODEX tool calls from JSONL when a live transcript already exists', async () => {
    const existingTranscript: ChatMessage[] = [
      ...transcriptAroundTool(),
      {
        id: 'session-lifecycle:event-between-tool-parts',
        source: 'agent',
        timestamp: '2026-02-14T00:00:02.500Z',
        order: 1.5,
        message: {
          type: 'session_lifecycle',
          lifecycle: {
            eventId: 'event-between-tool-parts',
            kind: 'TURN_INTERRUPTED',
            reason: 'PROVIDER_ERROR',
            message: 'Turn stopped: the provider returned an error.',
            timestamp: '2026-02-14T00:00:02.500Z',
          },
        },
      },
    ];

    mockRunningCodexSession();
    mocks.isHistoryHydrated.mockReturnValue(true);
    mocks.getTranscriptSnapshot.mockReturnValue(existingTranscript);
    mocks.loadCodexSessionHistory.mockResolvedValue({
      status: 'loaded',
      filePath: codexHistoryFile,
      history: [
        {
          type: 'assistant',
          content: 'before tool',
          timestamp: '2026-02-14T00:00:01.000Z',
        },
        {
          type: 'tool_use',
          content: '',
          timestamp: '2026-02-14T00:00:02.000Z',
          toolName: 'exec_command',
          toolId: 'call-missing',
          toolInput: { cmd: 'pwd', workdir: '/missing' },
        },
        {
          type: 'tool_result',
          content: 'failed before process start',
          timestamp: '2026-02-14T00:00:03.000Z',
          toolId: 'call-missing',
          isError: true,
        },
        {
          type: 'assistant',
          content: 'after tool',
          timestamp: '2026-02-14T00:00:04.000Z',
        },
      ],
    });

    await loadSession('session-codex-backfill');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledWith(
      expectedHistoryRead('codex-provider-session-1')
    );
    expect(mocks.replaceTranscript).toHaveBeenCalledTimes(1);
    const backfilledTranscript = mocks.replaceTranscript.mock.calls[0]?.[1] ?? [];
    expect(backfilledTranscript).toEqual(
      backfilledTool({ content: 'failed before process start', is_error: true })
    );
    expect(backfilledTranscript.map((message: { order: number }) => message.order)).toEqual([
      0, 1, 2, 2.5, 3, 4,
    ]);
    expect(backfilledTranscript.map((message: { id: string }) => message.id)).toEqual([
      'existing-user',
      'existing-assistant-1',
      expect.stringMatching(/^history-/),
      'session-lifecycle:event-between-tool-parts',
      expect.stringMatching(/^history-/),
      'existing-assistant-2',
    ]);
    expect(mocks.replaceTranscript).toHaveBeenCalledWith(
      'session-codex-backfill',
      expect.any(Array),
      {
        historySource: 'jsonl',
      }
    );
  });

  it('does not duplicate CODEX tool calls already captured by the live transcript', async () => {
    const existingTranscript = [
      liveToolCall(),
      {
        id: 'existing-result',
        source: 'agent',
        message: {
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: 1,
            content_block: {
              type: 'tool_result',
              tool_use_id: 'call-present',
              content: 'ok',
            },
          },
        },
        timestamp: '2026-02-14T00:00:03.000Z',
        order: 1,
      },
    ];

    mockRunningCodexSession();
    mocks.isHistoryHydrated.mockReturnValue(true);
    mocks.getTranscriptSnapshot.mockReturnValue(existingTranscript);
    mocks.loadCodexSessionHistory.mockResolvedValue({
      status: 'loaded',
      filePath: codexHistoryFile,
      history: capturedToolHistory(),
    });

    await loadSession('session-codex-no-dup');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(1);
    expect(mocks.replaceTranscript).not.toHaveBeenCalled();
    expect(mocks.markHistoryHydrated).toHaveBeenCalledWith('session-codex-no-dup', 'none');
  });

  it('shares one history read across concurrent load_session calls without corrupting jsonl to none', async () => {
    const existingTranscript = transcriptAroundTool();
    const loadedHistory = {
      status: 'loaded' as const,
      filePath: codexHistoryFile,
      history: [
        {
          type: 'assistant',
          content: 'before tool',
          timestamp: '2026-02-14T00:00:01.000Z',
        },
        {
          type: 'tool_use',
          content: '',
          timestamp: '2026-02-14T00:00:02.000Z',
          toolName: 'exec_command',
          toolId: 'call-concurrent',
          toolInput: { cmd: 'pwd', workdir: '/race' },
        },
        {
          type: 'tool_result',
          content: '/race',
          timestamp: '2026-02-14T00:00:03.000Z',
          toolId: 'call-concurrent',
        },
        {
          type: 'assistant',
          content: 'after tool',
          timestamp: '2026-02-14T00:00:04.000Z',
        },
      ],
    };

    let historyHydrationSource: 'jsonl' | 'acp_fallback' | 'none' | undefined = 'none';
    let latestTranscript = existingTranscript;
    mockRunningCodexSession();
    mocks.isHistoryHydrated.mockImplementation(() => historyHydrationSource !== undefined);
    mocks.getHistoryHydrationSource.mockImplementation(() => historyHydrationSource);
    mocks.getTranscriptSnapshot.mockImplementation(() => latestTranscript);
    mocks.markHistoryHydrated.mockImplementation(
      (_sessionId: string, source: 'jsonl' | 'acp_fallback' | 'none') => {
        historyHydrationSource = source;
      }
    );
    mocks.replaceTranscript.mockImplementation(
      (_sessionId: string, transcript: typeof existingTranscript) => {
        latestTranscript = transcript;
        historyHydrationSource = 'jsonl';
      }
    );

    const reading = deferred();
    const firstLoad = deferred<typeof loadedHistory>();
    mocks.loadCodexSessionHistory.mockImplementationOnce(() => {
      reading.resolve();
      return firstLoad.promise;
    });

    const firstHandle = loadSession('session-codex-concurrent');
    await reading.promise;
    const secondHydration = deferred();
    mocks.getHistoryHydrationSource.mockImplementationOnce(() => {
      secondHydration.resolve();
      return historyHydrationSource;
    });
    const secondHandle = loadSession('session-codex-concurrent');
    await secondHydration.promise;
    expect(mocks.findById).toHaveBeenCalledTimes(2);
    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(1);
    firstLoad.resolve(loadedHistory);
    await Promise.all([firstHandle, secondHandle]);

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(1);
    expect(mocks.replaceTranscript).toHaveBeenCalledTimes(1);
    expect(mocks.markHistoryHydrated).not.toHaveBeenCalledWith('session-codex-concurrent', 'none');
    expect(historyHydrationSource).toBe('jsonl');
  });

  it('rechecks CODEX tool backfill after a no-op cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-14T00:00:10.000Z'));
    const existingTranscript = [
      liveToolCall(),
      {
        id: 'existing-result',
        source: 'agent',
        message: {
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'call-present', content: 'ok' }],
          },
        },
        timestamp: '2026-02-14T00:00:03.000Z',
        order: 1,
      },
    ];

    mockRunningCodexSession();
    mocks.isHistoryHydrated.mockReturnValue(true);
    mocks.getHistoryHydrationSource.mockReturnValueOnce(undefined).mockReturnValue('none');
    mocks.getTranscriptSnapshot.mockReturnValue(existingTranscript);
    mocks.loadCodexSessionHistory
      .mockResolvedValueOnce({
        status: 'loaded',
        filePath: codexHistoryFile,
        history: capturedToolHistory(),
      })
      .mockResolvedValueOnce({
        status: 'loaded',
        filePath: codexHistoryFile,
        history: [
          ...capturedToolHistory(),
          {
            type: 'tool_use',
            content: '',
            timestamp: '2026-02-14T00:00:04.000Z',
            toolName: 'exec_command',
            toolId: 'call-missing',
            toolInput: { cmd: 'whoami' },
          },
          {
            type: 'tool_result',
            content: 'martin',
            timestamp: '2026-02-14T00:00:05.000Z',
            toolId: 'call-missing',
          },
        ],
      });

    await loadSession('session-codex-recheck');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(1);
    expect(mocks.replaceTranscript).not.toHaveBeenCalled();
    expect(mocks.markHistoryHydrated).toHaveBeenCalledWith('session-codex-recheck', 'none');

    await loadSession('session-codex-recheck');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    await loadSession('session-codex-recheck');

    expect(mocks.loadCodexSessionHistory).toHaveBeenCalledTimes(2);
    expect(mocks.replaceTranscript).toHaveBeenCalledWith(
      'session-codex-recheck',
      backfilledTool({ content: 'martin' }),
      { historySource: 'jsonl' }
    );
  });

  it('emits config options from the resolved projection', async () => {
    mockNewClaudeSession();
    mocks.isHistoryHydrated.mockReturnValue(false);
    mocks.getSessionConfigProjection.mockResolvedValue({
      currentProjection: () => ({
        capabilities: EMPTY_CHAT_BAR_CAPABILITIES,
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            category: 'model',
            currentValue: 'claude-sonnet-4-5',
            options: [{ value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
          },
        ],
      }),
    });
    await loadSession('session-1');

    expect(mocks.emitDelta).toHaveBeenCalledWith('session-1', {
      type: 'config_options_update',
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: 'claude-sonnet-4-5',
          options: [{ value: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
        },
      ],
    });
  });

  it('prefers fresh workspace Claude commands over cached globals on passive load', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'ff-slash-commands-'));
    tempDirs.push(worktreePath);
    const commandsDir = join(worktreePath, '.claude', 'commands');
    mkdirSync(commandsDir, { recursive: true });
    writeFileSync(
      join(commandsDir, 'workspace-only.md'),
      '---\ndescription: Workspace only\n---\n'
    );
    writeFileSync(
      join(commandsDir, 'duplicate.md'),
      '---\ndescription: Workspace duplicate\n---\n'
    );
    mockNewClaudeSession(worktreePath);
    mocks.getCachedCommands.mockResolvedValue([
      { name: '/global-only', description: 'Global only' },
      { name: '/duplicate', description: 'Cached global duplicate' },
      { name: '/project:foreign', description: 'Foreign workspace command' },
      { name: '/workspace:team:deploy', description: 'Nested foreign command' },
    ]);

    await loadSession('session-1');

    expect(mocks.emitDelta).toHaveBeenCalledWith('session-1', {
      type: 'slash_commands',
      slashCommands: [
        { name: 'duplicate', description: 'Workspace duplicate' },
        { name: 'workspace-only', description: 'Workspace only' },
        { name: '/global-only', description: 'Global only' },
      ],
    });
  });

  it('auto-enqueues and dispatches initial message when present', async () => {
    mockNewClaudeSession();
    mocks.consumeInitialMessage.mockReturnValue('Take a screenshot of the app');

    await loadSession('session-1', 'load-1');

    expect(mocks.consumeInitialMessage).toHaveBeenCalledWith('session-1');
    expect(mocks.enqueue).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ text: 'Take a screenshot of the app' })
    );
    expect(mocks.emitDelta).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ type: 'message_state_changed' })
    );
    expect(mocks.tryDispatchNextMessage).toHaveBeenCalledWith('session-1');
  });
});
