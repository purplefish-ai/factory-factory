import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionDomainService } from '@/backend/services/session';
import type { AgentMessage, SessionDeltaEvent } from '@/shared/acp-protocol';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  getCurrentProcessEnv: () => ({ ...process.env }),
}));

vi.mock('@/backend/services/session/service/acp', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    AcpEventTranslator: class MockAcpEventTranslator {
      translateSessionUpdate = vi.fn().mockReturnValue([]);
      clearTerminalOutput = vi.fn();
    },
  };
});

vi.mock('@/backend/interceptors/registry', () => ({
  interceptorRegistry: {
    notifyToolStart: vi.fn(),
    notifyToolComplete: vi.fn(),
  },
}));

vi.mock('@/backend/services/session/service/logging/acp-trace-logger.service', () => ({
  acpTraceLogger: { log: vi.fn() },
}));

vi.mock('@/backend/services/session/service/logging/session-file-logger.service', () => ({
  sessionFileLogger: { log: vi.fn() },
}));

import type { AcpEventProcessorDependencies } from './acp-event-processor';
import { AcpEventProcessor } from './acp-event-processor';

function makeDeps(
  overrides: Partial<AcpEventProcessorDependencies> = {}
): AcpEventProcessorDependencies {
  return {
    runtimeManager: {
      getClient: vi.fn(),
      isSessionWorking: vi.fn().mockReturnValue(true),
      isSessionPromptInFlight: vi.fn().mockReturnValue(true),
    } as unknown as AcpEventProcessorDependencies['runtimeManager'],
    sessionDomainService: {
      emitDelta: vi.fn(),
      appendClaudeEvent: vi.fn().mockReturnValue({ order: 3, messageId: 'sid-3' }),
      upsertClaudeEvent: vi.fn(
        (sid: string, _data: AgentMessage, order: number) => `${sid}-${order}`
      ),
      allocateOrder: vi.fn().mockReturnValue(2),
    } as unknown as AcpEventProcessorDependencies['sessionDomainService'],
    sessionPermissionService: {
      createPermissionBridge: vi.fn().mockReturnValue({ cancelAll: vi.fn() }),
      handlePermissionRequest: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionPermissionService'],
    sessionConfigService: {
      applyConfigOptionsUpdateDelta: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionConfigService'],
    onToolCallTimeout: vi.fn(),
    ...overrides,
  };
}

function assistantDelta(text: string): SessionDeltaEvent {
  return {
    type: 'agent_message',
    data: {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    },
  };
}

function toolStartDelta(): SessionDeltaEvent {
  return {
    type: 'agent_message',
    data: {
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'tool-1', name: 'Read', input: {} },
      },
    },
  };
}

function thoughtDelta(text: string): SessionDeltaEvent {
  return {
    type: 'agent_message',
    data: {
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: text },
      },
    },
  };
}

function persistedText(message: AgentMessage): string | undefined {
  const content = message.message?.content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  const first = content[0];
  return first?.type === 'text' ? first.text : undefined;
}

describe('AcpEventProcessor assistant text streaming', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps a stable attempt key until its prompt turn finishes', () => {
    const processor = new AcpEventProcessor(makeDeps());

    const firstAttemptKey = processor.beginPromptTurn('sid');

    expect(firstAttemptKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    expect(processor.getActivePromptAttemptKey('sid')).toBe(firstAttemptKey);

    processor.finishPromptTurn('sid');
    expect(processor.getActivePromptAttemptKey('sid')).toBeUndefined();

    const secondAttemptKey = processor.beginPromptTurn('sid');
    expect(secondAttemptKey).not.toBe(firstAttemptKey);
  });

  it.each(['password=hunter2', 'cookie=session%3Dprivate', 'Bearer private-token'])(
    'redacts raw provider errors from the persisted and emitted ACP transcript: %s',
    (error) => {
      const sessionDomainService = new SessionDomainService();
      const emitDelta = vi.spyOn(sessionDomainService, 'emitDelta');
      const processor = new AcpEventProcessor(makeDeps({ sessionDomainService }));

      processor.handleAcpDelta('sid', {
        type: 'agent_message',
        data: { type: 'error', error },
      });

      const transcript = sessionDomainService.getTranscriptSnapshot('sid');
      const emitted = emitDelta.mock.calls[0]?.[1];
      expect(JSON.stringify({ transcript, emitted })).not.toContain(error);
      expect(transcript[0]?.message?.error).toBe('The provider returned an error.');
      expect(transcript[0]?.message?.error?.length).toBeLessThanOrEqual(240);
    }
  );

  it('coalesces many chunks within the bounded flush interval and transmits text once', () => {
    const deps = makeDeps();
    vi.mocked(deps.sessionDomainService.allocateOrder).mockReturnValue(4);
    const processor = new AcpEventProcessor(deps);

    for (let index = 0; index < 200; index += 1) {
      processor.handleAcpDelta('sid', assistantDelta('x'));
    }

    expect(deps.sessionDomainService.upsertClaudeEvent).toHaveBeenCalledTimes(200);
    const lastPersisted = vi.mocked(deps.sessionDomainService.upsertClaudeEvent).mock.lastCall;
    expect(lastPersisted?.[0]).toBe('sid');
    expect(lastPersisted?.[2]).toBe(4);
    expect(persistedText(lastPersisted?.[1] as AgentMessage)).toBe('x'.repeat(200));
    expect(deps.sessionDomainService.emitDelta).not.toHaveBeenCalled();

    vi.advanceTimersByTime(24);
    expect(deps.sessionDomainService.emitDelta).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledOnce();
    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledWith('sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-4',
      order: 4,
      offset: 0,
      text: 'x'.repeat(200),
    });

    const emittedTextBytes = vi
      .mocked(deps.sessionDomainService.emitDelta)
      .mock.calls.reduce(
        (total, [, event]) =>
          total + (event.type === 'assistant_text_delta' ? event.text.length : 0),
        0
      );
    expect(emittedTextBytes).toBe(200);
  });

  it('persists complete assistant text before the live flush fires', () => {
    const sessionDomainService = new SessionDomainService();
    const emitDeltaSpy = vi.spyOn(sessionDomainService, 'emitDelta');
    const deps = makeDeps({ sessionDomainService });
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta('Hello'));
    processor.handleAcpDelta('sid', assistantDelta(' world'));

    const transcript = sessionDomainService.getTranscriptSnapshot('sid');
    expect(transcript).toHaveLength(1);
    expect(persistedText(transcript[0]?.message as AgentMessage)).toBe('Hello world');
    expect(emitDeltaSpy).not.toHaveBeenCalled();
  });

  it('emits later flush windows at the authoritative accumulated offset', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta('Hello'));
    vi.advanceTimersByTime(25);
    processor.handleAcpDelta('sid', assistantDelta(' world'));
    vi.advanceTimersByTime(25);

    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(1, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-2',
      order: 2,
      offset: 0,
      text: 'Hello',
    });
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(2, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-2',
      order: 2,
      offset: 5,
      text: ' world',
    });
  });

  it('flushes before a tool boundary and allocates a new order for the next text block', () => {
    const deps = makeDeps();
    vi.mocked(deps.sessionDomainService.allocateOrder)
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(4);
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta('before'));
    processor.handleAcpDelta('sid', toolStartDelta());
    processor.handleAcpDelta('sid', assistantDelta('after'));

    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(1, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-2',
      order: 2,
      offset: 0,
      text: 'before',
    });
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(
      2,
      'sid',
      expect.objectContaining({ type: 'agent_message', order: 3 })
    );

    vi.advanceTimersByTime(25);
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(3, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-4',
      order: 4,
      offset: 0,
      text: 'after',
    });
  });

  it('closes tool-free prompt turns so the next turn gets a new text block', () => {
    const deps = makeDeps();
    vi.mocked(deps.sessionDomainService.allocateOrder)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(2);
    const processor = new AcpEventProcessor(deps);

    processor.beginPromptTurn('sid');
    processor.handleAcpDelta('sid', assistantDelta('first'));
    processor.finishPromptTurn('sid');
    processor.beginPromptTurn('sid');
    processor.handleAcpDelta('sid', assistantDelta('second'));
    processor.finishPromptTurn('sid');

    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(1, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-1',
      order: 1,
      offset: 0,
      text: 'first',
    });
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(2, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-2',
      order: 2,
      offset: 0,
      text: 'second',
    });
  });

  it('flushes once and cancels the pending timer during teardown', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta('final'));
    expect(vi.getTimerCount()).toBe(1);
    processor.clearStreamingState('sid');
    expect(vi.getTimerCount()).toBe(0);

    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(25);
    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledOnce();
    processor.handleAcpDelta('sid', assistantDelta('next'));
    processor.clearStreamingState('sid');
    expect(deps.sessionDomainService.emitDelta).toHaveBeenLastCalledWith(
      'sid',
      expect.objectContaining({ text: 'next', offset: 0 })
    );
  });

  it('merges thought chunks and writes them before the next message', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', thoughtDelta('Let me '));
    processor.handleAcpDelta('sid', thoughtDelta('check'));
    expect(deps.sessionDomainService.appendClaudeEvent).not.toHaveBeenCalled();

    processor.handleAcpDelta('sid', toolStartDelta());

    const appended = vi.mocked(deps.sessionDomainService.appendClaudeEvent).mock.calls;
    expect(appended).toHaveLength(2);
    expect(appended[0]?.[1]).toMatchObject({
      type: 'stream_event',
      event: { delta: { type: 'thinking_delta', thinking: 'Let me check' } },
    });
    expect(appended[1]?.[1]).toMatchObject({
      event: { type: 'content_block_start', content_block: { type: 'tool_use' } },
    });
    // Live emission keeps the same order.
    const emitted = vi.mocked(deps.sessionDomainService.emitDelta).mock.calls;
    expect(emitted[0]?.[1]).toMatchObject({
      data: { event: { delta: { type: 'thinking_delta', thinking: 'Let me check' } } },
    });
    expect(emitted[1]?.[1]).toMatchObject({
      data: { event: { type: 'content_block_start', content_block: { type: 'tool_use' } } },
    });
  });

  it('writes a pending thought before a replayed user message', () => {
    const deps = makeDeps();
    vi.mocked(deps.runtimeManager.isSessionWorking).mockReturnValue(false);
    const injectCommittedUserMessage = vi.fn();
    Object.assign(deps.sessionDomainService, { injectCommittedUserMessage });
    const processor = new AcpEventProcessor(deps);
    const { onAcpEvent } = processor.createRuntimeEventHandler('sid');

    processor.handleAcpDelta('sid', thoughtDelta('earlier'));
    onAcpEvent?.('sid', {
      type: 'acp_session_update',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'next' } },
    } as Parameters<NonNullable<typeof onAcpEvent>>[1]);

    expect(deps.sessionDomainService.appendClaudeEvent).toHaveBeenCalledOnce();
    expect(
      vi.mocked(deps.sessionDomainService.appendClaudeEvent).mock.invocationCallOrder[0]
    ).toBeLessThan(injectCommittedUserMessage.mock.invocationCallOrder[0] ?? 0);
  });

  it('closes an open text block before a replayed user message', () => {
    const deps = makeDeps();
    vi.mocked(deps.runtimeManager.isSessionWorking).mockReturnValue(false);
    vi.mocked(deps.sessionDomainService.allocateOrder)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(3);
    const injectCommittedUserMessage = vi.fn();
    Object.assign(deps.sessionDomainService, { injectCommittedUserMessage });
    const processor = new AcpEventProcessor(deps);
    const { onAcpEvent } = processor.createRuntimeEventHandler('sid');

    processor.handleAcpDelta('sid', assistantDelta('A1'));
    onAcpEvent?.('sid', {
      type: 'acp_session_update',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Q2' } },
    } as Parameters<NonNullable<typeof onAcpEvent>>[1]);
    processor.handleAcpDelta('sid', assistantDelta('A2'));

    // A1 is flushed before Q2 is injected, and A2 starts its own message below Q2.
    expect(
      vi.mocked(deps.sessionDomainService.emitDelta).mock.invocationCallOrder[0] ?? Infinity
    ).toBeLessThan(injectCommittedUserMessage.mock.invocationCallOrder[0] ?? 0);
    expect(deps.sessionDomainService.allocateOrder).toHaveBeenCalledTimes(2);
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(1, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-1',
      order: 1,
      offset: 0,
      text: 'A1',
    });
    vi.advanceTimersByTime(25);
    expect(deps.sessionDomainService.emitDelta).toHaveBeenNthCalledWith(2, 'sid', {
      type: 'assistant_text_delta',
      messageId: 'sid-3',
      order: 3,
      offset: 0,
      text: 'A2',
    });
  });

  it('writes a pending thought after 25 ms, or before a runtime event that comes sooner', () => {
    const deps = makeDeps();
    const setRuntimeSnapshot = vi.fn();
    Object.assign(deps.sessionDomainService, {
      setRuntimeSnapshot,
      getRuntimeSnapshot: vi.fn().mockReturnValue({ phase: 'running' }),
    });
    const processor = new AcpEventProcessor(deps);
    const { onAcpEvent } = processor.createRuntimeEventHandler('sid');
    const emitDelta = vi.mocked(deps.sessionDomainService.emitDelta);

    processor.handleAcpDelta('sid', thoughtDelta('first'));
    vi.advanceTimersByTime(24);
    expect(emitDelta).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(emitDelta).toHaveBeenCalledOnce();

    processor.handleAcpDelta('sid', thoughtDelta('second'));
    onAcpEvent?.('sid', { type: 'acp_task_status_changed', active: true });
    expect(emitDelta).toHaveBeenCalledTimes(2);
    expect(emitDelta.mock.invocationCallOrder[1]).toBeLessThan(
      setRuntimeSnapshot.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('flushes a pending thought when the prompt turn finishes', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', thoughtDelta('done thinking'));
    processor.finishPromptTurn('sid');

    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledOnce();
    expect(deps.sessionDomainService.emitDelta).toHaveBeenCalledWith(
      'sid',
      expect.objectContaining({ type: 'agent_message', order: 3 })
    );
  });

  it('closes an open text block when a thought starts', () => {
    const deps = makeDeps();
    vi.mocked(deps.sessionDomainService.allocateOrder)
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(4);
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta('before'));
    processor.handleAcpDelta('sid', thoughtDelta('hmm'));
    processor.handleAcpDelta('sid', assistantDelta('after'));

    expect(deps.sessionDomainService.allocateOrder).toHaveBeenCalledTimes(2);
  });

  it('ignores empty assistant chunks without allocating an order', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);

    processor.handleAcpDelta('sid', assistantDelta(''));

    expect(deps.sessionDomainService.allocateOrder).not.toHaveBeenCalled();
    expect(deps.sessionDomainService.upsertClaudeEvent).not.toHaveBeenCalled();
    expect(deps.sessionDomainService.emitDelta).not.toHaveBeenCalled();
  });
});
