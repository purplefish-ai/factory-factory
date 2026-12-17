// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getMutationKey } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { LeftControls } from '@/client/features/chat/chat-input/components/input-controls';
import { loadSettings, persistSettings } from '@/client/features/chat/chat-persistence';
import type { AcpConfigOption } from '@/client/features/chat/reducer';
import {
  useChatWebSocket,
  type UseChatWebSocketReturn,
} from '@/client/features/chat/use-chat-websocket';
import { getLiveSessionControlId } from '@/client/features/session-controls';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  FakeWebSocket,
  installFakeWebSocket,
  lastSocket,
} from '@/hooks/fake-websocket.test-helpers';
import { type ChatBarCapabilities, EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { pendingStore } from './pending-submission-storage';
import { SessionActivityIndicator } from './session-activity-indicator';

vi.mock('./pending-submission-storage', () => ({
  pendingStore: { list: vi.fn(async () => []), write: vi.fn(), remove: vi.fn() },
}));
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const capabilities: ChatBarCapabilities = {
  ...EMPTY_CHAT_BAR_CAPABILITIES,
  provider: 'CODEX',
  model: {
    enabled: true,
    selected: 'six-sol',
    options: [
      { value: 'six-sol', label: '6 Sol' },
      { value: 'six-luna', label: '6 Luna' },
    ],
  },
  reasoning: {
    enabled: true,
    selected: 'low',
    options: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
    ],
  },
  planMode: { enabled: true },
};
const modelOption: AcpConfigOption = {
  id: 'runtime-model',
  category: 'model',
  name: 'Model',
  type: 'select',
  currentValue: 'six-sol',
  options: [
    { value: 'six-sol', name: '6 Sol' },
    { value: 'six-luna', name: '6 Luna' },
  ],
};
const reasoningOption: AcpConfigOption = {
  id: 'thought_level',
  name: 'Reasoning',
  type: 'select',
  currentValue: 'low',
  options: [
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High' },
  ],
};
const outboundSchema = z.object({
  type: z.string(),
  requestId: z.string().optional(),
  loadRequestId: z.string().optional(),
  settings: z
    .object({ selectedModel: z.string(), reasoningEffort: z.string().nullable() })
    .optional(),
});
const cleanups: (() => void)[] = [];

function loadRequestIds(socket: FakeWebSocket) {
  return socket.sent
    .map((raw) => outboundSchema.parse(JSON.parse(raw)))
    .filter((message) => message.type === 'load_session')
    .map((message) => z.string().parse(message.loadRequestId));
}

function loadRequestIdOf(socket: FakeWebSocket) {
  const id = loadRequestIds(socket).at(-1);
  if (!id) {
    throw new Error('No load_session sent');
  }
  return id;
}

function Harness({
  chatRef,
  sessionId,
}: {
  chatRef: { current: UseChatWebSocketReturn | undefined };
  sessionId: string;
}) {
  const fileInputRef = createRef<HTMLInputElement>();
  const chat = useChatWebSocket({ dbSessionId: sessionId });
  chatRef.current = chat;
  return (
    <>
      <SessionActivityIndicator
        work={chat.sessionRuntime.work}
        showThinking={false}
        controlSessionId={getLiveSessionControlId(
          chat.runtimeSessionId,
          chat.connected && chat.controlsHydrated,
          chat.sessionRuntime
        )}
      />
      <LeftControls
        settings={chat.chatSettings}
        capabilities={chat.chatCapabilities}
        capabilitiesLoaded={chat.chatCapabilitiesLoaded}
        acpConfigOptions={chat.acpConfigOptions}
        onSetConfigOption={chat.setConfigOption}
        onModelChange={(selectedModel) => chat.updateSettings({ selectedModel })}
        onReasoningChange={() => undefined}
        onThinkingChange={() => undefined}
        onPlanModeChange={() => undefined}
        running={false}
        disabled={false}
        fileInputRef={fileInputRef}
        onFileSelect={() => undefined}
        supportedImageTypes={[]}
        onQuickAction={() => undefined}
        quickActionsOpen={false}
        onQuickActionsOpenChange={() => undefined}
      />
    </>
  );
}

async function mount(initialCapabilities = capabilities) {
  const chatRef: { current: UseChatWebSocketReturn | undefined } = { current: undefined };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();
  const client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            if (op.path !== 'session.promptStatus') {
              observer.next({ result: { data: [] } });
              observer.complete();
              return;
            }
            observer.next({
              result: {
                data: {
                  generation: 'generation',
                  storageScope: 'local',
                  capability: 'durable-human-prompts-v1',
                  revision: 1,
                  hold: null,
                  attempts: [],
                  submissions: [],
                },
              },
            });
            observer.complete();
          }),
    ],
  });
  const render = (sessionId: string) =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <trpc.Provider client={client} queryClient={queryClient}>
          <TooltipProvider>
            <Harness chatRef={chatRef} sessionId={sessionId} />
          </TooltipProvider>
        </trpc.Provider>
      </QueryClientProvider>
    );
  await act(() => render('websocket-config'));
  cleanups.push(() => {
    root.unmount();
    queryClient.clear();
    container.remove();
  });
  const socket = lastSocket();
  await act(() => socket.open());
  await act(() => socket.receive({ type: 'chat_capabilities', capabilities: initialCapabilities }));
  return {
    container,
    socket,
    queryClient,
    switchSession: async (sessionId: string) => {
      await act(() => render(sessionId));
    },
    get chat() {
      if (!chatRef.current) {
        throw new Error('Hook did not render');
      }
      return chatRef.current;
    },
    hydrate: async (socket: FakeWebSocket, configOptions: AcpConfigOption[]) => {
      const loadRequestId = loadRequestIdOf(socket);
      await act(() =>
        socket.receive({
          type: 'session_replay_batch',
          loadRequestId,
          replayEvents: [
            {
              type: 'session_runtime_snapshot',
              sessionRuntime: {
                phase: 'idle',
                processState: 'alive',
                activity: 'IDLE',
                updatedAt: new Date().toISOString(),
                work: {
                  controlRuntimeId: 'live-runtime',
                  promptInFlight: false,
                  runningSubagents: 0,
                  activeGoals: 0,
                  backgroundTasks: [
                    {
                      id: 'live-task',
                      name: 'Live process',
                      kind: 'shell',
                      stopControl: { controlId: 'live-control', runtimeId: 'live-runtime' },
                    },
                  ],
                },
              },
            },
            { type: 'chat_capabilities', capabilities },
            { type: 'config_options_update', configOptions },
          ],
        })
      );
    },
    reconnect: async () => {
      await act(() => window.dispatchEvent(new Event('online')));
      const next = lastSocket();
      expect(next).not.toBe(socket);
      await act(() => next.open());
      return next;
    },
  };
}

describe('chat hydration over the socket', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function batch(
    type: 'session_snapshot' | 'session_replay_batch',
    loadRequestId?: string,
    processState: 'alive' | 'stopped' = 'alive'
  ) {
    const sessionRuntime = {
      phase: 'idle',
      processState,
      activity: 'IDLE',
      updatedAt: '2026-11-09T00:00:00.000Z',
    };
    return type === 'session_snapshot'
      ? { type, loadRequestId, messages: [], queuedMessages: [], sessionRuntime }
      : {
          type,
          loadRequestId,
          replayEvents: [{ type: 'session_runtime_snapshot', sessionRuntime }],
        };
  }

  it.each(['session_snapshot', 'session_replay_batch'] as const)(
    'keeps retrying until a matching %s and ignores duplicates',
    async (type) => {
      const harness = await mount();
      const { socket } = harness;
      const id = loadRequestIdOf(socket);
      await act(() => {
        socket.receive(batch(type));
        socket.receive(batch(type, 'older-load'));
        vi.advanceTimersByTime(10_000);
      });
      expect(harness.chat.controlsHydrated).toBe(false);
      expect(harness.chat.runtimeSessionId).toBeNull();
      expect(loadRequestIds(socket)).toEqual([id, id]);

      await act(() => socket.receive(batch(type, id)));
      expect(harness.chat.controlsHydrated).toBe(true);
      expect(harness.chat.runtimeSessionId).toBe('websocket-config');
      expect(harness.chat.processStatus.state).toBe('alive');
      await act(() => {
        socket.receive(batch(type, id, 'stopped'));
        vi.advanceTimersByTime(10_000);
      });
      expect(harness.chat.processStatus.state).toBe('alive');
      expect(loadRequestIds(socket)).toEqual([id, id]);
    }
  );

  it('cancels the delayed loading indicator and retries when hydration arrives immediately', async () => {
    const harness = await mount();
    const { socket } = harness;
    const id = loadRequestIdOf(socket);
    await act(() => socket.receive(batch('session_snapshot', id)));
    await act(() => vi.advanceTimersByTime(300));
    expect(harness.chat.sessionStatus.phase).toBe('ready');
    expect(harness.chat.controlsHydrated).toBe(true);
    await act(() => vi.advanceTimersByTime(10_000));
    expect(loadRequestIds(socket)).toEqual([id]);
  });

  it('cancels loading on disconnect and retries only the new request on reconnect', async () => {
    const harness = await mount();
    const oldId = loadRequestIdOf(harness.socket);
    await act(() => harness.socket.drop());
    await act(() => vi.advanceTimersByTime(300));
    expect(harness.chat.sessionStatus.phase).not.toBe('loading');
    const next = await harness.reconnect();
    const nextId = loadRequestIdOf(next);
    expect(nextId).not.toBe(oldId);
    await act(() => next.receive(batch('session_snapshot', oldId)));
    await act(() => vi.advanceTimersByTime(10_000));
    expect(harness.chat.controlsHydrated).toBe(false);
    expect(loadRequestIds(next)).toEqual([nextId, nextId]);
  });

  async function exhaustRetries() {
    const harness = await mount();
    const { socket } = harness;
    const id = loadRequestIdOf(socket);
    // The session's own loading indicator times out before the socket exhausts retries.
    await act(() => vi.advanceTimersByTime(39_999));
    await act(() => socket.receive(batch('session_snapshot')));
    expect(harness.chat.controlsHydrated).toBe(false);
    await act(() => vi.advanceTimersByTime(1));
    expect(loadRequestIds(socket)).toEqual([id, id, id, id]);
    expect(harness.chat.sessionStatus.phase).not.toBe('loading');
    expect(harness.chat.controlsHydrated).toBe(false);
    return { harness, socket, id };
  }

  it('accepts a late matching response after the last retry times out', async () => {
    const { harness, socket, id } = await exhaustRetries();
    await act(() => socket.receive(batch('session_snapshot', 'older-load')));
    expect(harness.chat.controlsHydrated).toBe(false);
    await act(() => socket.receive(batch('session_replay_batch', id)));
    expect(harness.chat.controlsHydrated).toBe(true);
    expect(harness.chat.processStatus.state).toBe('alive');
  });

  it('stops accepting late replies once an untagged snapshot has hydrated the session', async () => {
    const { harness, socket, id } = await exhaustRetries();
    await act(() => socket.receive(batch('session_snapshot')));
    expect(harness.chat.controlsHydrated).toBe(true);
    await act(() => socket.receive(batch('session_replay_batch', id, 'stopped')));
    expect(harness.chat.processStatus.state).toBe('alive');
  });
});

it('ignores stale frame-limit errors while the current load is pending', async () => {
  vi.useFakeTimers();
  try {
    const test = await mount();
    await act(() => vi.advanceTimersByTime(300));
    await act(() =>
      test.socket.receive({
        type: 'error',
        code: 413,
        loadRequestId: 'older-load',
        message: 'Old frame rejected',
      })
    );
    expect(test.chat.sessionStatus.phase).toBe('loading');
    expect(test.chat.messages).toHaveLength(0);
    await act(() => vi.advanceTimersByTime(10_000));
    expect(loadRequestIds(test.socket)).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each([413, 409])(
  'settles a terminal correlated load without retrying or enabling unhydrated controls (%s)',
  async (code) => {
    vi.useFakeTimers();
    try {
      const test = await mount();
      const loadRequestId = loadRequestIdOf(test.socket);
      await act(() =>
        test.socket.receive({
          type: 'error',
          code,
          loadRequestId,
          message: 'Replay exceeds frame limit; raise WEBSOCKET_MAX_FRAME_BYTES and reconnect.',
        })
      );
      await act(() => vi.advanceTimersByTime(40_000));
      expect(test.chat.sessionStatus.phase).not.toBe('loading');
      expect(test.chat.controlsHydrated).toBe(false);
      expect(loadRequestIds(test.socket)).toHaveLength(1);
      expect(FakeWebSocket.created).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  }
);

beforeEach(() => {
  sessionStorage.clear();
  installFakeWebSocket();
  vi.stubGlobal('matchMedia', () => ({
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(async () => {
  await act(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
  });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('real chat WebSocket configuration lifecycle', () => {
  it('keeps a model choice outbound when disconnecting before a model is confirmed', async () => {
    const harness = await mount({
      ...capabilities,
      model: { ...capabilities.model, selected: undefined },
    });
    await act(() => harness.chat.updateSettings({ selectedModel: 'six-luna' }));
    await act(() => harness.socket.close());
    expect(harness.chat.chatSettings.selectedModel).toBe('six-luna');
    const next = await harness.reconnect();
    await act(() => harness.chat.sendMessage('Use the visible model choice'));
    expect(outboundSchema.parse(JSON.parse(next.sent.at(-1)!)).settings?.selectedModel).toBe(
      'six-luna'
    );
  });

  it('does not persist a previous session rollback under the newly selected session', async () => {
    const saved = {
      selectedModel: 'six-luna',
      reasoningEffort: 'high',
      thinkingEnabled: true,
      planModeEnabled: true,
    };
    persistSettings('next-session', saved);
    const harness = await mount();
    await harness.hydrate(harness.socket, [modelOption, reasoningOption]);
    await act(() => harness.chat.setConfigOption(reasoningOption.id, 'high'));
    await harness.switchSession('next-session');
    expect(loadSettings('next-session')).toEqual(saved);
  });

  it('rolls back an unanswered native change on socket close and adopts reconnect settings', async () => {
    const harness = await mount();
    // Use an existing supported alias here; alias coverage is tested separately.
    const option = { ...reasoningOption, id: 'reasoning_effort' };
    await harness.hydrate(harness.socket, [modelOption, option]);
    await act(() => harness.chat.setConfigOption(option.id, 'high'));
    expect(harness.chat.acpConfigOptions?.find((item) => item.id === option.id)?.currentValue).toBe(
      'high'
    );
    await act(() => harness.socket.close());
    expect(harness.chat.connected).toBe(false);
    expect(harness.chat.acpConfigOptions?.find((item) => item.id === option.id)?.currentValue).toBe(
      'low'
    );
    expect(harness.chat.chatSettings.reasoningEffort).toBe('low');
    expect(loadSettings('websocket-config')?.reasoningEffort).toBe('low');
    const next = await harness.reconnect();
    await harness.hydrate(next, [modelOption, { ...option, currentValue: 'high' }]);
    await act(() => harness.chat.sendMessage('Use server-confirmed reconnect settings'));
    expect(outboundSchema.parse(JSON.parse(next.sent.at(-1)!)).settings?.reasoningEffort).toBe(
      'high'
    );
  });

  it.each(['rejected', 'lost'] as const)(
    'restores a capability model choice with a %s reply',
    async (reply) => {
      const harness = await mount();
      await act(() => harness.chat.updateSettings({ selectedModel: 'six-luna' }));
      expect(harness.chat.chatSettings.selectedModel).toBe('six-luna');
      if (reply === 'rejected') {
        const requestId = outboundSchema.parse(JSON.parse(harness.socket.sent.at(-1)!)).requestId;
        expect(requestId).toBeDefined();
        await act(() =>
          harness.socket.receive({ type: 'error', message: 'Model rejected', requestId })
        );
      }
      await act(() => harness.socket.close());
      expect(harness.chat.chatSettings.selectedModel).toBe('six-sol');
      expect(loadSettings('websocket-config')?.selectedModel).toBe('six-sol');
      const next = await harness.reconnect();
      await harness.hydrate(next, [modelOption]);
      await act(() => harness.chat.sendMessage('Use the old confirmed model'));
      expect(outboundSchema.parse(JSON.parse(next.sent.at(-1)!)).settings?.selectedModel).toBe(
        'six-sol'
      );
    }
  );

  it('adopts a capability-only reconnect model when the lost command actually succeeded', async () => {
    const harness = await mount();
    await act(() => harness.chat.updateSettings({ selectedModel: 'six-luna' }));
    await act(() => harness.socket.close());
    const next = await harness.reconnect();
    await act(() =>
      next.receive({
        type: 'chat_capabilities',
        capabilities: {
          ...capabilities,
          model: { ...capabilities.model, selected: 'six-luna' },
        },
      })
    );
    await act(() => harness.chat.sendMessage('Use the accepted server model'));
    expect(outboundSchema.parse(JSON.parse(next.sent.at(-1)!)).settings?.selectedModel).toBe(
      'six-luna'
    );
  });

  it('does not replay a model change that was rolled back as unsent while disconnected', async () => {
    const harness = await mount();
    await act(() => harness.socket.close());
    expect(harness.chat.connected).toBe(false);

    await act(() => harness.chat.updateSettings({ selectedModel: 'six-luna' }));
    expect(harness.chat.chatSettings.selectedModel).toBe('six-sol');
    expect(
      harness.chat.messages.some(
        (message) =>
          message.message?.type === 'error' && message.message.error?.includes('not sent')
      )
    ).toBe(true);

    const next = await harness.reconnect();
    const replayedTypes = next.sent.map((raw) => outboundSchema.parse(JSON.parse(raw)).type);
    expect(replayedTypes).not.toContain('set_model');
  });

  it('does not replay a config option change that was rolled back as unsent', async () => {
    const harness = await mount();
    await harness.hydrate(harness.socket, [modelOption, reasoningOption]);
    await act(() => harness.socket.close());

    await act(() => harness.chat.setConfigOption(reasoningOption.id, 'high'));
    expect(harness.chat.chatSettings.reasoningEffort).toBe('low');

    const next = await harness.reconnect();
    const replayedTypes = next.sent.map((raw) => outboundSchema.parse(JSON.parse(raw)).type);
    expect(replayedTypes).not.toContain('set_config_option');
  });

  it('shows the real native model control as busy until its correlated reply arrives', async () => {
    const harness = await mount();
    await harness.hydrate(harness.socket, [modelOption]);
    await act(() => harness.chat.setConfigOption(modelOption.id, 'six-luna'));
    const trigger = () =>
      harness.container.querySelector('[aria-label="Provider and model: Codex · 6 Luna"]');
    expect(trigger()).not.toBeNull();
    expect(trigger()?.getAttribute('aria-busy')).toBe('true');
    const requestId = outboundSchema.parse(JSON.parse(harness.socket.sent.at(-1)!)).requestId;
    await act(() => {
      harness.socket.receive({
        type: 'config_options_update',
        configOptions: [{ ...modelOption, currentValue: 'six-luna' }],
      });
      harness.socket.receive({ type: 'config_option_applied', requestId });
    });
    expect(trigger()?.getAttribute('aria-busy')).toBe('false');
  });
});

it('withholds targeted controls until accepted hydration on every connection', async () => {
  const harness = await mount();
  expect(harness.chat.controlsHydrated).toBe(false);
  await harness.hydrate(harness.socket, [modelOption, reasoningOption]);
  expect(harness.chat.controlsHydrated).toBe(true);
  await act(() =>
    harness.container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
  );
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).not.toBeNull();
  await act(() => harness.socket.close());
  expect(harness.chat.controlsHydrated).toBe(false);
  const next = await harness.reconnect();
  expect(harness.chat.connected).toBe(true);
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).toBeNull();
  await harness.hydrate(next, [modelOption, reasoningOption]);
  expect(harness.chat.controlsHydrated).toBe(true);
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).not.toBeNull();
});

it('withdraws hydrated controls while recovery replaces a closing socket before onclose fires', async () => {
  const harness = await mount();
  await harness.hydrate(harness.socket, [modelOption, reasoningOption]);
  await act(() =>
    harness.container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
  );
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).not.toBeNull();
  harness.socket.readyState = 2;
  vi.spyOn(harness.socket, 'close').mockImplementation(() => {
    harness.socket.readyState = 3;
  });
  await act(() => window.dispatchEvent(new Event('online')));
  const next = lastSocket();
  expect(next).not.toBe(harness.socket);
  expect(harness.chat.connected).toBe(false);
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).toBeNull();
  await act(() => next.open());
  expect(harness.chat.connected).toBe(true);
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).toBeNull();
  await act(() => harness.socket.onclose?.({ type: 'close' }));
  expect(harness.chat.connected).toBe(true);
  await harness.hydrate(next, [modelOption, reasoningOption]);
  expect(harness.container.querySelector('[aria-label^="Stop process"]')).not.toBeNull();
});

function chunkedReplay(loadRequestId: string, text: string) {
  const bytes = Buffer.from(
    JSON.stringify({
      type: 'session_replay_batch',
      loadRequestId,
      replayEvents: [
        {
          type: 'session_runtime_snapshot',
          sessionRuntime: {
            phase: 'idle',
            processState: 'stopped',
            activity: 'IDLE',
            updatedAt: '2026-10-18T12:00:00Z',
          },
        },
        {
          type: 'message_state_changed',
          id: 'framed-user',
          newState: 'ACCEPTED',
          userMessage: { text, timestamp: '2026-10-18T12:00:00Z', order: 7 },
        },
        { type: 'message_state_changed', id: 'framed-user', newState: 'COMMITTED' },
      ],
    })
  );
  const total = Math.ceil(bytes.length / 31);
  return Array.from({ length: total }, (_, index) => ({
    type: 'session_replay_chunk',
    replayId: 'test-replay',
    index,
    total,
    byteLength: bytes.length,
    chunk: bytes.subarray(index * 31, (index + 1) * 31).toString('base64'),
  }));
}

it('hydrates only a complete correlated replay and discards a partial replay across reconnect', async () => {
  const harness = await mount(capabilities);
  const oldId = loadRequestIdOf(harness.socket);
  const oldFrames = chunkedReplay(oldId, 'stale 👋');
  await act(() => harness.socket.receive(oldFrames[0]));
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.chat.messages).toHaveLength(0);
  await act(() => harness.socket.close());
  const next = await harness.reconnect();
  await act(() => {
    for (const frame of oldFrames.slice(1)) {
      next.receive(frame);
    }
  });
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.chat.messages).toHaveLength(0);
  await act(() => {
    for (const frame of oldFrames) {
      next.receive(frame);
    }
  });
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.chat.messages).toHaveLength(0);
  const text = 'reconnected 👋日本語\n"';
  const frames = chunkedReplay(loadRequestIdOf(next), text);
  await act(() => {
    for (const frame of frames.slice(0, -1)) {
      next.receive(frame);
    }
  });
  expect(harness.chat.controlsHydrated).toBe(false);
  expect(harness.chat.messages).toHaveLength(0);
  await act(() => next.receive(frames.at(-1)));
  expect(harness.chat.controlsHydrated).toBe(true);
  expect(harness.chat.messages).toMatchObject([
    { id: 'framed-user', text, timestamp: '2026-10-18T12:00:00Z', order: 7 },
  ]);
});

it('reports a restart as pending only for the session being restarted', async () => {
  const harness = await mount();
  const startRestart = (id: string) =>
    act(async () => {
      harness.queryClient.getMutationCache().build(
        harness.queryClient,
        { mutationKey: getMutationKey(trpc.session.restartSession) },
        {
          context: undefined,
          data: undefined,
          error: null,
          failureCount: 0,
          failureReason: null,
          isPaused: false,
          status: 'pending',
          variables: { id },
          submittedAt: 0,
        }
      );
      // The mutation cache notifies subscribers on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  expect(harness.chat.isRestartingSession).toBe(false);
  await startRestart('websocket-config');
  expect(harness.chat.isRestartingSession).toBe(true);
  // A second session's restart neither clears nor borrows the first one's state.
  await startRestart('other-session');
  expect(harness.chat.isRestartingSession).toBe(true);
  await harness.switchSession('idle-session');
  expect(harness.chat.isRestartingSession).toBe(false);
  await harness.switchSession('other-session');
  expect(harness.chat.isRestartingSession).toBe(true);
});

it('shows advisory notices in the current viewer without changing transcript or runtime', async () => {
  const warning = vi.spyOn(toast, 'warning');
  const error = vi.spyOn(toast, 'error');
  const generic = vi.spyOn(toast, 'message');
  const harness = await mount();
  await harness.hydrate(harness.socket, []);
  const state = harness.chat;
  const notice = {
    type: 'provider_notice',
    notice: {
      severity: 'warning',
      title: 'Using defaults',
      description: 'Integration unavailable.',
    },
  };
  await act(() => harness.socket.receive(notice));
  await act(() =>
    harness.socket.receive({
      type: 'provider_notice',
      notice: { severity: 'error', title: 'Index unavailable', description: null },
    })
  );
  await act(() =>
    harness.socket.receive({
      type: 'provider_notice',
      notice: { severity: '_future_severity', title: 'Custom status' },
    })
  );
  expect(warning).toHaveBeenCalledExactlyOnceWith('Using defaults', {
    description: 'Integration unavailable.',
  });
  expect(error).toHaveBeenCalledExactlyOnceWith('Index unavailable', { description: undefined });
  expect(generic).toHaveBeenCalledExactlyOnceWith('Custom status', { description: undefined });
  expect(harness.chat.messages).toEqual(state.messages);
  expect(harness.chat.sessionRuntime).toEqual(state.sessionRuntime);
  await harness.hydrate(harness.socket, []);
  expect(warning).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
  expect(generic).toHaveBeenCalledTimes(1);
});

describe('invalid chat frames', () => {
  it('drops an invalid frame with a logged and visible diagnostic', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const toastError = vi.spyOn(toast, 'error');
    try {
      const harness = await mount();
      await harness.hydrate(harness.socket, [modelOption]);
      await act(() => harness.socket.receive({ type: 'permission_request', toolName: 'Bash' }));

      expect(harness.chat.pendingRequest).toEqual({ type: 'none' });
      expect(consoleError).toHaveBeenCalledWith(
        '[chat] Dropped an invalid WebSocket frame',
        expect.objectContaining({ type: 'permission_request' })
      );
      expect(toastError).toHaveBeenCalledOnce();
    } finally {
      consoleError.mockRestore();
      toastError.mockRestore();
    }
  });

  it('does not treat an invalid replay envelope as the pending load', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = await mount();
      await act(() =>
        harness.socket.receive({
          type: 'session_replay_batch',
          loadRequestId: loadRequestIdOf(harness.socket),
          replayEvents: 'not events',
        })
      );

      expect(harness.chat.controlsHydrated).toBe(false);
      expect(consoleError).toHaveBeenCalledOnce();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('replays the valid events of a batch and reports the dropped ones', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const harness = await mount();
      await act(() =>
        harness.socket.receive({
          type: 'session_replay_batch',
          loadRequestId: loadRequestIdOf(harness.socket),
          replayEvents: [
            {
              type: 'message_state_changed',
              id: 'kept',
              newState: 'ACCEPTED',
              userMessage: { text: 'kept', timestamp: '2026-11-09T00:00:00Z', order: 1 },
            },
            { type: 'message_state_changed', id: 'dropped', newState: 'LOST' },
            { type: 'message_state_changed', id: 'kept', newState: 'COMMITTED' },
          ],
        })
      );

      expect(harness.chat.controlsHydrated).toBe(true);
      expect(harness.chat.messages).toMatchObject([{ id: 'kept', text: 'kept' }]);
      expect(consoleError).toHaveBeenCalledWith(
        '[chat] Dropped invalid elements from a WebSocket frame',
        expect.objectContaining({
          type: 'session_replay_batch',
          dropped: [expect.objectContaining({ path: 'replayEvents.1' })],
        })
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

it('does not send or clear the composer when saving a pending copy fails', async () => {
  const harness = await mount();
  const failed = new DOMException('Full', 'QuotaExceededError');
  vi.mocked(pendingStore.write).mockRejectedValueOnce(failed);
  await act(() => harness.chat.setInputDraft('draft with no space'));
  await act(() => harness.chat.sendMessage('draft with no space'));
  expect(harness.chat.inputDraft).toBe('draft with no space');
  expect(harness.chat.pendingMessages.size).toBe(0);
  expect(harness.socket.sent.map((raw) => JSON.parse(raw).type)).not.toContain('queue_message');
});

it('does not send a late storage completion on a replacement socket', async () => {
  const harness = await mount();
  const storage = Promise.withResolvers<void>();
  vi.mocked(pendingStore.write).mockReturnValueOnce(storage.promise);
  await act(() => harness.chat.setInputDraft('earlier connection'));
  await act(() => harness.chat.sendMessage('earlier connection'));
  await act(() => harness.socket.close());
  const next = await harness.reconnect();
  await act(() => storage.resolve());
  expect(harness.chat.inputDraft).toBe('earlier connection');
  expect(next.sent.map((raw) => JSON.parse(raw).type)).not.toContain('queue_message');
});
