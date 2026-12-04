// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/chat-protocol';
import {
  createInitialSessionRuntimeState,
  type SessionRuntimeState,
} from '@/shared/session-runtime';
import type { ChatPendingRequestView } from './workspace-chat-view-model';
import { ChatContent } from './workspace-detail-chat-content';
import {
  type ChatContentOverrides,
  chatContentProps,
} from './workspace-detail-chat-content.story-fixtures';

const transcript = vi.hoisted(() => vi.fn());
const input = vi.hoisted(() => vi.fn((_props: { placeholder: string }) => null));
const subagentState = vi.hoisted(() => ({
  siblingStatus: 'completed' as 'completed' | 'starting' | 'waiting' | 'running',
}));

vi.mock('@/client/features/chat', async () => ({
  getChatPendingRequestType: (
    await vi.importActual<typeof import('@/client/features/chat/pending-request-type')>(
      '@/client/features/chat/pending-request-type'
    )
  ).getChatPendingRequestType,
  useTranscriptSend: (
    await vi.importActual<typeof import('@/client/features/chat/use-transcript-send')>(
      '@/client/features/chat/use-transcript-send'
    )
  ).useTranscriptSend,
  AgentErrorStrip: (
    await vi.importActual<typeof import('@/client/features/chat/agent-error-strip')>(
      '@/client/features/chat/agent-error-strip'
    )
  ).AgentErrorStrip,
  useGroupedChatMessages: () => [],
  ChatTranscript: (props: { header?: React.ReactNode }) => {
    transcript(props);
    return props.header;
  },
  ChatInput: input,
  PermissionPrompt: () => null,
  QuestionPrompt: () => null,
}));
vi.mock('@/client/features/voice', () => ({ VoiceModeToggle: () => null }));
vi.mock('./use-retry-workspace-init', () => ({
  useRetryWorkspaceInit: () => ({ retry: vi.fn(), retryInit: { isPending: false } }),
}));

const runningRuntime: SessionRuntimeState = {
  ...createInitialSessionRuntimeState(),
  phase: 'running',
  activity: 'WORKING',
  processState: 'alive',
};

describe('ChatContent init banner ownership', () => {
  it.each(['warning', 'error'] as const)(
    'leaves %s script failures to the workspace banner',
    (kind) => {
      const workspace = {
        initBanner: {
          kind,
          message: 'Init script failed',
          showRetry: true,
          showPlay: false,
          showDismiss: true,
        },
        isScriptFailed: true,
      };
      const container = document.createElement('div');
      const root = createRoot(container);
      try {
        flushSync(() => root.render(<ChatContent {...chatContentProps({ workspace })} />));
        expect(container.textContent).not.toContain('Init script failed');
        expect(transcript.mock.lastCall?.[0].header).toBeUndefined();
        flushSync(() =>
          root.render(
            <ChatContent
              {...chatContentProps({ workspace: { ...workspace, isScriptFailed: false } })}
            />
          )
        );
        expect(container.textContent).toContain('Init script failed');
        expect(container.textContent).toContain('Retry setup');
      } finally {
        flushSync(() => root.unmount());
      }
    }
  );
});

describe('ChatContent runtime error placeholder', () => {
  it.each([
    { processState: 'alive' as const, errorMessage: 'Request timed out' },
    { processState: 'stopped' as const, errorMessage: 'Agent startup failed' },
    {
      processState: 'stopped' as const,
      lastExit: {
        code: 137,
        timestamp: '2026-09-17T00:00:00Z',
        unexpected: true,
      },
    },
  ])('uses accurate retry wording for $processState runtime errors', (runtime) => {
    const props = chatContentProps({
      session: {
        runtime: { ...createInitialSessionRuntimeState(), ...runtime, phase: 'error' },
      },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      const strip = container.querySelector('[data-testid="agent-error-strip"]');
      expect(strip?.querySelector('[role="alert"]')?.textContent).toContain(
        runtime.errorMessage ?? 'Exited unexpectedly (code 137)'
      );
      expect(transcript.mock.lastCall?.[0].header).toBeUndefined();
      expect(input.mock.lastCall?.[0].placeholder).toBe(
        "Couldn't continue this chat. Type a message to retry…"
      );
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

describe('ChatContent agent error strip', () => {
  const lastUserMessage: ChatMessage = {
    id: 'user-2',
    source: 'user',
    text: 'Run the migration again',
    attachments: [
      {
        id: 'notes',
        name: 'notes.txt',
        type: 'text/plain',
        contentType: 'text',
        size: 5,
        data: 'notes',
      },
    ],
    timestamp: '2026-09-17T00:00:00Z',
    order: 2,
  };
  const errorRuntime: SessionRuntimeState = {
    ...createInitialSessionRuntimeState(),
    phase: 'error',
    processState: 'alive',
    errorMessage: 'Provider returned HTTP 529 (Overloaded)',
  };

  function errorProps(overrides: ChatContentOverrides = {}) {
    const send = vi.fn();
    const restart = vi.fn();
    const props = chatContentProps({
      ...overrides,
      session: { runtime: errorRuntime, restart, ...overrides.session },
      transcript: {
        messages: [
          {
            id: 'user-1',
            source: 'user',
            text: 'First',
            timestamp: '2026-09-17T00:00:00Z',
            order: 1,
          },
          lastUserMessage,
        ],
        ...overrides.transcript,
      },
      composer: { send, ...overrides.composer },
    });
    return { props, send, restart };
  }

  function button(container: HTMLElement, name: string) {
    return [...container.querySelectorAll('button')].find(
      (element) => element.textContent === name || element.getAttribute('aria-label') === name
    );
  }

  it('retries by resending the last user message without touching the draft', () => {
    const { props, send, restart } = errorProps();
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      expect(transcript.mock.lastCall?.[0].scroll.followRequest).toBeUndefined();
      flushSync(() => button(container, 'Retry')?.click());
      expect(transcript.mock.lastCall?.[0].scroll.followRequest).toBeDefined();
      expect(send).toHaveBeenCalledWith('Run the migration again', {
        preserveInput: true,
        attachments: lastUserMessage.attachments,
      });
      flushSync(() => button(container, 'Restart agent')?.click());
      expect(restart).toHaveBeenCalledTimes(1);
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('compacts by queueing /compact while keeping the draft and its attachments', () => {
    const { props, send } = errorProps();
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      const onCompact = (input.mock.lastCall?.[0] as { onCompact?: () => void } | undefined)
        ?.onCompact;
      expect(onCompact).toBeTypeOf('function');
      flushSync(() => onCompact?.());
      expect(send).toHaveBeenCalledExactlyOnceWith('/compact', { preserveInput: true });
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('hides Retry when there is no sent message and disables it while offline', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(<ChatContent {...errorProps({ transcript: { messages: [] } }).props} />)
      );
      expect(button(container, 'Retry')).toBeUndefined();
      expect(button(container, 'Restart agent')).toBeDefined();
      flushSync(() =>
        root.render(<ChatContent {...errorProps({ session: { connected: false } }).props} />)
      );
      expect(button(container, 'Retry')?.disabled).toBe(true);
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('disables Retry while a send awaits confirmation', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      const pendingMessages = new Map([['send-1', { text: 'Run it', sessionId: 'session-1' }]]);
      flushSync(() =>
        root.render(<ChatContent {...errorProps({ transcript: { pendingMessages } }).props} />)
      );
      expect(button(container, 'Retry')?.disabled).toBe(true);
      flushSync(() => root.render(<ChatContent {...errorProps().props} />));
      expect(button(container, 'Retry')?.disabled).toBe(false);
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('stays dismissed for the same error and returns after the error clears', () => {
    const { props } = errorProps();
    const withSession = (session: ChatContentOverrides['session']) =>
      chatContentProps({ session }, props);
    const container = document.createElement('div');
    const root = createRoot(container);
    const strip = () => container.querySelector('[data-testid="agent-error-strip"]');
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      flushSync(() => button(container, 'Dismiss error')?.click());
      expect(strip()).toBeNull();
      flushSync(() =>
        root.render(<ChatContent {...chatContentProps({ composer: { draft: 'typing' } }, props)} />)
      );
      expect(strip()).toBeNull();
      const timedOut = { ...errorRuntime, errorMessage: 'Request timed out' };
      flushSync(() => root.render(<ChatContent {...withSession({ runtime: timedOut })} />));
      expect(strip()?.textContent).toContain('Request timed out');
      flushSync(() => button(container, 'Dismiss error')?.click());
      flushSync(() =>
        root.render(
          <ChatContent {...withSession({ runtime: createInitialSessionRuntimeState() })} />
        )
      );
      expect(strip()).toBeNull();
      flushSync(() => root.render(<ChatContent {...withSession({ runtime: timedOut })} />));
      expect(strip()?.textContent).toContain('Request timed out');
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

describe('ChatContent message queue wording', () => {
  it.each([
    { promptInFlight: false, placeholder: 'Type a message…' },
    { promptInFlight: true, placeholder: 'Message will be queued…' },
    { promptInFlight: undefined, placeholder: 'Message will be queued…' },
  ])(
    'uses prompt ownership when promptInFlight=$promptInFlight',
    ({ promptInFlight, placeholder }) => {
      const props = chatContentProps({
        session: {
          status: { phase: 'running' },
          runtime: {
            ...runningRuntime,
            work:
              promptInFlight === undefined
                ? undefined
                : {
                    promptInFlight,
                    backgroundTasks: [{ id: 'preview', name: 'pnpm dev', kind: 'shell' }],
                    runningSubagents: 0,
                    activeGoals: 0,
                  },
          },
        },
      });
      const root = createRoot(document.createElement('div'));
      try {
        flushSync(() => root.render(<ChatContent {...props} />));
        expect(input.mock.lastCall?.[0].placeholder).toBe(placeholder);
        expect(input.mock.lastCall?.[0]).toMatchObject({
          running: true,
          promptInFlight: promptInFlight ?? true,
        });
      } finally {
        flushSync(() => root.unmount());
      }
    }
  );
});

describe('ChatContent pending request wording', () => {
  it.each([
    {
      request: {
        type: 'permission',
        request: {
          requestId: 'r-1',
          toolName: 'Bash',
          toolInput: { command: 'ls' },
          timestamp: '2026-09-17T00:00:00Z',
        },
      },
      pendingRequestType: 'permission_request',
      placeholder: 'Respond to the request above, or queue a message…',
    },
    {
      request: {
        type: 'permission',
        request: {
          requestId: 'r-2',
          toolName: 'ExitPlanMode',
          toolInput: {},
          timestamp: '2026-09-17T00:00:00Z',
        },
      },
      pendingRequestType: 'plan_approval',
      placeholder: 'Approve the plan or keep planning…',
    },
    {
      request: {
        type: 'question',
        request: {
          requestId: 'r-3',
          toolName: 'AskUserQuestion',
          questions: [],
          timestamp: '2026-09-17T00:00:00Z',
        },
      },
      pendingRequestType: 'user_question',
      placeholder: 'Answer the question above, or queue a message…',
    },
  ] satisfies {
    request: ChatPendingRequestView['request'];
    pendingRequestType: string;
    placeholder: string;
  }[])('says the agent waits on a $pendingRequestType', (testCase) => {
    const props = chatContentProps({
      session: { status: { phase: 'running' }, runtime: runningRuntime },
      pendingRequest: { request: testCase.request },
    });
    const withSession = (session: ChatContentOverrides['session']) =>
      chatContentProps({ session }, props);
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      expect(input.mock.lastCall?.[0].placeholder).toBe(testCase.placeholder);
      expect(transcript.mock.lastCall?.[0]).toMatchObject({
        pendingRequestType: testCase.pendingRequestType,
      });
      flushSync(() =>
        root.render(
          <ChatContent
            {...withSession({ runtime: { ...runningRuntime, processState: 'stopped' } })}
          />
        )
      );
      expect(transcript.mock.lastCall?.[0].pendingRequestType).toBeNull();
      expect(input.mock.lastCall?.[0].placeholder).not.toBe(testCase.placeholder);

      flushSync(() =>
        root.render(
          <ChatContent
            {...withSession({
              runtime: { ...runningRuntime, phase: 'stopping' },
              status: { phase: 'stopping' },
            })}
          />
        )
      );
      expect(transcript.mock.lastCall?.[0].pendingRequestType).toBeNull();
      flushSync(() =>
        root.render(
          <ChatContent
            {...withSession({
              runtime: { ...runningRuntime, phase: 'idle' },
              status: { phase: 'ready' },
            })}
          />
        )
      );
      expect(input.mock.lastCall?.[0].placeholder).toBe('Type a message to start the agent…');
      expect(transcript.mock.lastCall?.[0].pendingRequestType).toBeNull();
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

describe('ChatContent transcript ownership', () => {
  it.each(['starting', 'waiting', 'running'] as const)(
    'matches the running count when a sibling is %s',
    (siblingStatus) => {
      subagentState.siblingStatus = siblingStatus;
      const onOpenSubagent = vi.fn();
      const props = chatContentProps({ workspace: { onOpenSubagent } });
      const root = createRoot(document.createElement('div'));
      try {
        flushSync(() => root.render(<ChatContent {...props} />));
        const display = transcript.mock.lastCall?.[0];
        if (siblingStatus === 'running') {
          expect(display.onOpenSingleSubagent).toBeUndefined();
        } else {
          expect(display.onOpenSingleSubagent).toBeTypeOf('function');
          display.onOpenSingleSubagent();
          expect(onOpenSubagent).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              subagent: expect.objectContaining({ id: 'agent-1' }),
            })
          );
        }
      } finally {
        flushSync(() => root.unmount());
        subagentState.siblingStatus = 'completed';
      }
    }
  );
  it.each(['agent-1', 'agent-2'])('opens lifecycle target %s in its parent session', (id) => {
    const onOpenSubagent = vi.fn();
    const props = chatContentProps({
      workspace: { onOpenSubagent },
      session: { name: 'Main chat' },
    });
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      const display = transcript.mock.lastCall?.[0];
      expect(display.onOpenSubagent).toBeTypeOf('function');
      display.onOpenSubagent(id);
      expect(onOpenSubagent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          parentSessionId: 'session-1',
          parentSessionName: 'Main chat',
          subagent: expect.objectContaining({ id }),
        })
      );
      display.onOpenSubagent('missing');
      expect(onOpenSubagent).toHaveBeenCalledOnce();
      display.onOpenSingleSubagent();
      expect(onOpenSubagent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          subagent: expect.objectContaining({ id: 'agent-1' }),
        })
      );
    } finally {
      flushSync(() => root.unmount());
    }
  });
  it('opens an active sub-agent transcript directly from the chat list', () => {
    const onOpenSubagent = vi.fn();
    const props = chatContentProps({
      workspace: { onOpenSubagent },
      session: { name: 'Main chat' },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      const list = transcript.mock.lastCall?.[0].runningSubagentList;
      flushSync(() => root.render(list));
      expect(container.textContent).toContain('Review code');
      expect(container.textContent).not.toContain('Finished task');
      container.querySelector<HTMLButtonElement>('li button')?.click();
      expect(onOpenSubagent).toHaveBeenCalledWith(
        expect.objectContaining({
          parentSessionId: 'session-1',
          parentSessionName: 'Main chat',
          subagent: expect.objectContaining({ id: 'agent-1' }),
        })
      );
    } finally {
      flushSync(() => root.unmount());
    }
  });

  it('delegates its scroll lifecycle to the shared transcript', () => {
    const scroll = {
      identity: 'workspace-1/main/session-1',
      active: true,
      ready: true,
      initialIntent: 'following' as const,
      initialPosition: null,
    };
    const props = chatContentProps({ transcript: { scroll } });
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() => root.render(<ChatContent {...props} />));
      expect(transcript).toHaveBeenLastCalledWith(expect.objectContaining({ scroll }));
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

vi.mock('@/client/features/subagents', async () => {
  const subagents = [
    {
      id: 'agent-1',
      name: 'Review code',
      status: 'running',
      createdAt: null,
      updatedAt: null,
      completedAt: null,
      latestActivity: null,
      resultPreview: null,
    },
    {
      id: 'agent-2',
      name: 'Finished task',
      status: 'completed',
      createdAt: null,
      updatedAt: null,
      completedAt: null,
      latestActivity: null,
      resultPreview: null,
    },
  ];
  return {
    SubagentList: (
      await vi.importActual<typeof import('@/client/features/subagents/subagent-list')>(
        '@/client/features/subagents/subagent-list'
      )
    ).SubagentList,
    useSubagentTimelineMessages: (messages: unknown[]) => {
      const currentSubagents = subagents.map((agent) =>
        agent.id === 'agent-2' ? { ...agent, status: subagentState.siblingStatus } : agent
      );
      return {
        messages,
        subagents: currentSubagents,
        error: null,
        subagentListState: { kind: 'ready', subagents: currentSubagents },
      };
    },
  };
});
