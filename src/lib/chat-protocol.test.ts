import { describe, expect, it } from 'vitest';
import type { AgentMessage, ChatMessage } from '@/lib/chat-protocol';
import {
  createEmptyTokenStats,
  updateTokenStatsFromResult,
  filterDuplicateResultMessages,
  groupAdjacentToolCalls,
  isReasoningToolCall,
  isToolSequence,
} from '@/lib/chat-protocol';
import { parseChatServerMessage } from '@/shared/acp-protocol/protocol/chat-server-message-schema';

const accepts = (data: unknown) => parseChatServerMessage(data).success;
const snapshotFields = {
  queuedMessages: [],
  sessionRuntime: {
    phase: 'idle',
    processState: 'alive',
    activity: 'IDLE',
    updatedAt: '2026-07-30T12:22:23.353Z',
  },
};

type LifecycleAgentMessage = Extract<AgentMessage, { type: 'session_lifecycle' }>;

const validLifecycleAgentMessage: LifecycleAgentMessage = {
  type: 'session_lifecycle',
  lifecycle: {
    eventId: 'event-1',
    kind: 'SESSION_STOPPED',
    reason: 'SYSTEM_STOP',
    message: 'Session stopped by the system.',
    timestamp: '2026-07-30T12:22:23.353Z',
  },
};

describe('sub-agent change websocket validation', () => {
  it('accepts direct and session-delta-wrapped invalidations', () => {
    const invalidation = {
      type: 'subagents_changed',
      sessionId: 'db-session-1',
      subagentId: 'child-1',
      change: 'completed',
    };

    expect(accepts(invalidation)).toBe(true);
    expect(accepts({ type: 'session_delta', data: invalidation })).toBe(true);
  });

  it.each([
    ['missing sessionId', { type: 'subagents_changed', subagentId: 'child-1', change: 'updated' }],
    [
      'empty sessionId',
      { type: 'subagents_changed', sessionId: '', subagentId: 'child-1', change: 'updated' },
    ],
    [
      'missing subagentId',
      { type: 'subagents_changed', sessionId: 'db-session-1', change: 'updated' },
    ],
    [
      'empty subagentId',
      { type: 'subagents_changed', sessionId: 'db-session-1', subagentId: '', change: 'updated' },
    ],
    [
      'invalid change',
      {
        type: 'subagents_changed',
        sessionId: 'db-session-1',
        subagentId: 'child-1',
        change: 'deleted',
      },
    ],
  ])('rejects direct and session-delta-wrapped invalidations with %s', (_label, invalidation) => {
    expect(accepts(invalidation)).toBe(false);
    expect(accepts({ type: 'session_delta', data: invalidation })).toBe(false);
  });
});

describe('session lifecycle websocket validation', () => {
  it('accepts the complete discriminated lifecycle payload', () => {
    expect(
      accepts({
        type: 'agent_message',
        order: 0,
        data: validLifecycleAgentMessage,
      })
    ).toBe(true);
  });

  it.each([
    ['missing lifecycle', undefined],
    [
      'empty event id',
      {
        ...validLifecycleAgentMessage.lifecycle,
        eventId: '',
      },
    ],
    [
      'invalid kind',
      {
        ...validLifecycleAgentMessage.lifecycle,
        kind: 'UNKNOWN_KIND',
      },
    ],
    [
      'invalid reason',
      {
        ...validLifecycleAgentMessage.lifecycle,
        reason: 'UNKNOWN_REASON',
      },
    ],
    [
      'empty copy',
      {
        ...validLifecycleAgentMessage.lifecycle,
        message: '',
      },
    ],
    [
      'invalid timestamp',
      {
        ...validLifecycleAgentMessage.lifecycle,
        timestamp: 'not-a-timestamp',
      },
    ],
  ])('rejects %s', (_label, lifecycle) => {
    expect(
      accepts({
        type: 'agent_message',
        order: 0,
        data: {
          type: 'session_lifecycle',
          ...(lifecycle === undefined ? {} : { lifecycle }),
        },
      })
    ).toBe(false);
  });

  it('validates lifecycle rows carried by authoritative session snapshots', () => {
    const lifecycleRow = {
      id: 'session-lifecycle:event-1',
      source: 'agent',
      timestamp: validLifecycleAgentMessage.lifecycle.timestamp,
      order: 0,
      message: validLifecycleAgentMessage,
    };

    expect(accepts({ type: 'session_snapshot', ...snapshotFields, messages: [lifecycleRow] })).toBe(
      true
    );
    expect(
      accepts({
        type: 'session_snapshot',
        ...snapshotFields,
        messages: [
          {
            ...lifecycleRow,
            message: {
              ...validLifecycleAgentMessage,
              lifecycle: {
                ...validLifecycleAgentMessage.lifecycle,
                reason: 'UNKNOWN_REASON',
              },
            },
          },
        ],
      })
    ).toBe(false);
  });

  it.each([
    ['null', null],
    ['string', 'invalid'],
    ['number', 42],
    ['boolean', true],
  ])('rejects %s entries in authoritative session snapshots', (_label, message) => {
    expect(accepts({ type: 'session_snapshot', ...snapshotFields, messages: [message] })).toBe(
      false
    );
  });
});

function createToolUseMessage(params: {
  id: string;
  name: string;
  input: Record<string, unknown>;
  order: number;
}): ChatMessage {
  const agentMessage: AgentMessage = {
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: params.id,
        name: params.name,
        input: params.input,
      },
    },
  };
  return {
    id: `msg-${params.order}`,
    source: 'agent',
    message: agentMessage,
    timestamp: '2026-02-16T00:00:00.000Z',
    order: params.order,
  };
}

function createToolResultMessage(
  toolUseId: string,
  order: number,
  options: { content?: string; isError?: boolean } = {}
): ChatMessage {
  const agentMessage: AgentMessage = {
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: options.content ?? 'ok',
          is_error: options.isError ?? false,
        },
      ],
    },
  };
  return {
    id: `msg-${order}`,
    source: 'agent',
    message: agentMessage,
    timestamp: '2026-02-16T00:00:00.000Z',
    order,
  };
}

function createAssistantTextMessage(order: number): ChatMessage {
  const agentMessage: AgentMessage = {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
    },
  };
  return {
    id: `msg-${order}`,
    source: 'agent',
    message: agentMessage,
    timestamp: '2026-02-16T00:00:00.000Z',
    order,
  };
}

function createResultMessage(result: unknown, order: number): ChatMessage {
  return {
    id: `msg-${order}`,
    source: 'agent',
    message: { type: 'result', result },
    timestamp: '2026-02-16T00:00:00.000Z',
    order,
  };
}

describe('groupAdjacentToolCalls', () => {
  it.each([
    ['object-valued usage', { sessionUpdate: 'usage_update', used: 15_000 }],
    ['empty string', ''],
    ['whitespace-only string', '   '],
  ])('omits %s results from rendering output', (_label, result) => {
    const assistant = createAssistantTextMessage(2);
    const grouped = groupAdjacentToolCalls([
      createAssistantTextMessage(0),
      createResultMessage(result, 1),
      assistant,
    ]);

    expect(grouped).toEqual([createAssistantTextMessage(0), assistant]);
  });

  it('keeps non-empty string result messages in rendering output', () => {
    const result = createResultMessage('Completed successfully', 0);

    expect(groupAdjacentToolCalls([result])).toEqual([result]);
  });

  it('does not let usage results split matching tool calls and results', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({ id: 'call-1', name: 'Read', input: {}, order: 0 }),
      createResultMessage({ sessionUpdate: 'usage_update', used: 15_000 }, 1),
      createToolResultMessage('call-1', 2),
    ]);

    expect(grouped).toHaveLength(1);
    expect(isToolSequence(grouped[0]!)).toBe(true);
    if (isToolSequence(grouped[0]!)) {
      expect(grouped[0].pairedCalls[0]).toMatchObject({
        id: 'call-1',
        status: 'success',
        result: { content: 'ok', isError: false },
      });
    }
  });

  it('filters reasoning tool calls from grouped tool sequences', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({
        id: 'reasoning-1',
        name: 'reasoning',
        input: { type: 'reasoning' },
        order: 0,
      }),
      createToolResultMessage('reasoning-1', 1),
      createToolUseMessage({
        id: 'read-1',
        name: 'Read',
        input: { file_path: 'src/app.ts' },
        order: 2,
      }),
      createToolResultMessage('read-1', 3),
      createAssistantTextMessage(4),
    ]);

    expect(grouped).toHaveLength(2);
    expect(isToolSequence(grouped[0]!)).toBe(true);
    if (isToolSequence(grouped[0]!)) {
      expect(grouped[0].pairedCalls).toHaveLength(1);
      expect(grouped[0].pairedCalls[0]?.name).toBe('Read');
    }
  });

  it('drops tool sequences that only contain reasoning calls', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({
        id: 'reasoning-1',
        name: 'reasoning',
        input: { type: 'reasoning' },
        order: 0,
      }),
      createToolResultMessage('reasoning-1', 1),
      createAssistantTextMessage(2),
    ]);

    expect(grouped).toHaveLength(1);
    expect(isToolSequence(grouped[0]!)).toBe(false);
  });

  it('reconciles delayed tool_result events for previously flushed sequences', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({
        id: 'call-1',
        name: 'exec_command',
        input: { cmd: 'git commit -m "test"' },
        order: 0,
      }),
      createAssistantTextMessage(1),
      createToolResultMessage('call-1', 2),
      createAssistantTextMessage(3),
    ]);

    expect(grouped).toHaveLength(3);
    expect(isToolSequence(grouped[0]!)).toBe(true);
    if (isToolSequence(grouped[0]!)) {
      expect(grouped[0].pairedCalls).toHaveLength(1);
      expect(grouped[0].pairedCalls[0]?.id).toBe('call-1');
      expect(grouped[0].pairedCalls[0]?.status).toBe('success');
    }
  });

  it('pairs contiguous calls and results in occurrence order when a tool ID is reused', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({ id: 'call-reused', name: 'Read', input: {}, order: 0 }),
      createToolUseMessage({ id: 'call-reused', name: 'Read', input: {}, order: 1 }),
      createToolResultMessage('call-reused', 2),
      createToolResultMessage('call-reused', 3),
    ]);

    expect(grouped).toHaveLength(1);
    expect(isToolSequence(grouped[0]!)).toBe(true);
    if (isToolSequence(grouped[0]!)) {
      expect(grouped[0].pairedCalls.map((call) => call.status)).toEqual(['success', 'success']);
    }
  });

  it('reconciles delayed results in occurrence order when a tool ID is reused', () => {
    const grouped = groupAdjacentToolCalls([
      createToolUseMessage({ id: 'call-reused', name: 'Read', input: {}, order: 0 }),
      createAssistantTextMessage(1),
      createToolUseMessage({ id: 'call-reused', name: 'Read', input: {}, order: 2 }),
      createAssistantTextMessage(3),
      createToolResultMessage('call-reused', 4, { content: 'first result' }),
      createToolResultMessage('call-reused', 5, { content: 'second result', isError: true }),
    ]);

    const toolSequences = grouped.filter(isToolSequence);
    expect(
      toolSequences.map((sequence) => {
        const call = sequence.pairedCalls[0];
        return { status: call?.status, result: call?.result };
      })
    ).toEqual([
      { status: 'success', result: { content: 'first result', isError: false } },
      { status: 'error', result: { content: 'second result', isError: true } },
    ]);
  });
});

describe('isReasoningToolCall', () => {
  it('does not throw for malformed non-string tool names', () => {
    expect(() => isReasoningToolCall(null, {})).not.toThrow();
    expect(() => isReasoningToolCall(123, {})).not.toThrow();
    expect(() => isReasoningToolCall({}, {})).not.toThrow();
  });

  it('returns false for malformed non-string tool names', () => {
    expect(isReasoningToolCall(null, {})).toBe(false);
    expect(isReasoningToolCall(123, {})).toBe(false);
    expect(isReasoningToolCall({}, {})).toBe(false);
  });

  it('does not throw for malformed non-object input values', () => {
    expect(() => isReasoningToolCall('Bash', null)).not.toThrow();
    expect(() => isReasoningToolCall('Bash', 'oops')).not.toThrow();
    expect(() => isReasoningToolCall('Bash', 123)).not.toThrow();
    expect(() => isReasoningToolCall('Bash', ['reasoning'])).not.toThrow();
  });

  it('returns false for malformed non-reasoning input values', () => {
    expect(isReasoningToolCall('Bash', null)).toBe(false);
    expect(isReasoningToolCall('Bash', 'oops')).toBe(false);
    expect(isReasoningToolCall('Bash', 123)).toBe(false);
    expect(isReasoningToolCall('Bash', ['reasoning'])).toBe(false);
  });
});

describe('filterDuplicateResultMessages', () => {
  function makeUser(order: number): ChatMessage {
    return {
      id: `user-${order}`,
      source: 'user',
      text: 'hello',
      timestamp: '2026-02-16T00:00:00.000Z',
      order,
    };
  }

  function makeAssistant(text: string, order: number): ChatMessage {
    return {
      id: `assistant-${order}`,
      source: 'agent',
      message: {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      },
      timestamp: '2026-02-16T00:00:00.000Z',
      order,
    };
  }

  function makeResult(text: string, order: number): ChatMessage {
    return {
      id: `result-${order}`,
      source: 'agent',
      message: { type: 'result', result: text },
      timestamp: '2026-02-16T00:00:00.000Z',
      order,
    };
  }

  it('filters result that duplicates preceding assistant text', () => {
    const messages = [makeUser(0), makeAssistant('hello', 1), makeResult('hello', 2)];
    const filtered = filterDuplicateResultMessages(messages);
    expect(filtered).toHaveLength(2);
    expect(filtered.map((m) => m.id)).toEqual(['user-0', 'assistant-1']);
  });

  it('keeps result with different text than preceding assistant', () => {
    const messages = [makeUser(0), makeAssistant('hello', 1), makeResult('goodbye', 2)];
    const filtered = filterDuplicateResultMessages(messages);
    expect(filtered).toHaveLength(3);
  });

  it('keeps result with empty text (metadata-only)', () => {
    const messages = [makeUser(0), makeAssistant('hello', 1), makeResult('', 2)];
    const filtered = filterDuplicateResultMessages(messages);
    expect(filtered).toHaveLength(3);
  });

  it('keeps result when there is no preceding assistant', () => {
    const messages = [makeUser(0), makeResult('hello', 1)];
    const filtered = filterDuplicateResultMessages(messages);
    expect(filtered).toHaveLength(2);
  });

  it('does not look past a user message boundary', () => {
    const messages = [makeAssistant('hello', 0), makeUser(1), makeResult('hello', 2)];
    const filtered = filterDuplicateResultMessages(messages);
    expect(filtered).toHaveLength(3);
  });

  it('does not look past a result message boundary (previous turn)', () => {
    const messages = [
      makeAssistant('hello', 0),
      makeResult('hello', 1),
      makeAssistant('world', 2),
      makeResult('hello', 3),
    ];
    const filtered = filterDuplicateResultMessages(messages);
    // result at order 1 is a dup of assistant at order 0 → filtered
    // result at order 3 text "hello" does NOT match assistant at order 2 "world",
    // and the scan must not cross the result boundary at order 1 to reach assistant at order 0
    expect(filtered).toHaveLength(3);
    expect(filtered.map((m) => m.id)).toEqual(['assistant-0', 'assistant-2', 'result-3']);
  });
});

describe('ACP session cost', () => {
  it('uses cumulative readings including zero independently of occupancy and legacy USD', () => {
    const empty = createEmptyTokenStats();
    expect(empty.sessionCost).toBeNull();
    const first = updateTokenStatsFromResult(empty, {
      type: 'result',
      total_cost_usd: 9,
      result: {
        sessionUpdate: 'usage_update',
        used: 'unknown',
        size: 0,
        cost: { amount: 1.25, currency: 'EUR' },
      },
    });
    expect(first.sessionCost).toEqual({ amount: 1.25, currency: 'EUR' });
    expect(first.contextUsedTokens).toBeNull();
    const next = updateTokenStatsFromResult(first, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', cost: { amount: 2, currency: 'EUR' } },
    });
    expect(next.sessionCost).toEqual({ amount: 2, currency: 'EUR' });
    const zero = updateTokenStatsFromResult(next, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', cost: { amount: 0, currency: 'JPY' } },
    });
    expect(zero.sessionCost).toEqual({ amount: 0, currency: 'JPY' });
  });

  it.each([
    null,
    undefined,
    { amount: -1, currency: 'USD' },
    { amount: Number.POSITIVE_INFINITY, currency: 'USD' },
    { amount: '1.25', currency: 'USD' },
    { amount: 1.25 },
    { amount: 1.25, currency: '   ' },
    { amount: 1.25, currency: 42 },
    { amount: 1.25, currency: 'x'.repeat(65) },
  ])('keeps the previous cost when a later usage reading reports %j', (cost) => {
    const previous = { ...createEmptyTokenStats(), sessionCost: { amount: 1.25, currency: 'EUR' } };
    const updated = updateTokenStatsFromResult(previous, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', used: 12, size: 100, cost },
    });
    expect(updated.sessionCost).toEqual(previous.sessionCost);
    expect(updated.contextUsedTokens).toBe(12);
  });

  it('uses the latest valid legacy USD result when no ACP cost is present', () => {
    const empty = createEmptyTokenStats();
    expect(
      updateTokenStatsFromResult(empty, { type: 'result', total_cost_usd: -1 }).sessionCost
    ).toBeNull();
    const first = updateTokenStatsFromResult(empty, { type: 'result', total_cost_usd: 0.25 });
    expect(first.sessionCost).toEqual({ amount: 0.25, currency: 'USD' });
    const later = updateTokenStatsFromResult(first, { type: 'result', total_cost_usd: 0 });
    expect(later.sessionCost).toEqual({ amount: 0, currency: 'USD' });
  });

  it.each(['credits', 'USD'])(
    'prefers reported ACP cost in %s over later legacy USD',
    (currency) => {
      const legacy = updateTokenStatsFromResult(createEmptyTokenStats(), {
        type: 'result',
        total_cost_usd: 0.25,
      });
      const reported = updateTokenStatsFromResult(legacy, {
        type: 'result',
        result: { sessionUpdate: 'usage_update', cost: { amount: 0, currency } },
      });
      const later = updateTokenStatsFromResult(reported, {
        type: 'result',
        total_cost_usd: 0.5,
        result: { sessionUpdate: 'usage_update', used: 12, size: 100, cost: null },
      });
      expect(later.sessionCost).toEqual({ amount: 0, currency });
      expect(later.contextUsedTokens).toBe(12);
      const updated = updateTokenStatsFromResult(later, {
        type: 'result',
        result: { sessionUpdate: 'usage_update', cost: { amount: 1, currency } },
      });
      expect(updated.sessionCost).toEqual({ amount: 1, currency });
    }
  );

  it('retains a provider unit and an explicit zero', () => {
    const stats = updateTokenStatsFromResult(createEmptyTokenStats(), {
      type: 'result',
      result: { sessionUpdate: 'usage_update', cost: { amount: 0, currency: 'credits' } },
    });
    expect(stats.sessionCost).toEqual({ amount: 0, currency: 'credits' });
  });
});

describe('ACP context occupancy', () => {
  it('replaces occupancy after compaction while retaining cumulative accounting', () => {
    const stats = { ...createEmptyTokenStats(), inputTokens: 90_000, outputTokens: 20_000 };
    const before = updateTokenStatsFromResult(stats, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', used: 80_000, size: 200_000 },
    });
    const after = updateTokenStatsFromResult(before, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', used: 0, size: 100_000 },
    });
    expect(before.contextUsedTokens).toBe(80_000);
    expect(after.contextUsedTokens).toBe(0);
    expect(after.contextWindow).toBe(100_000);
    expect(after.inputTokens).toBe(90_000);
    expect(after.outputTokens).toBe(20_000);
    // Native compaction can raise occupancy in a short conversation; a higher reading still replaces.
    const higher = updateTokenStatsFromResult(after, {
      type: 'result',
      result: { sessionUpdate: 'usage_update', used: 95_000, size: 100_000 },
    });
    expect(higher.contextUsedTokens).toBe(95_000);
  });

  it.each([
    { sessionUpdate: 'usage_update', used: -1, size: 200_000 },
    { sessionUpdate: 'usage_update', used: '12', size: 200_000 },
    { sessionUpdate: 'usage_update', used: 12, size: 0 },
    { sessionUpdate: 'usage_update', used: 12 },
    { used: 12, size: 200_000 },
  ])('ignores malformed occupancy updates: %j', (result) => {
    const stats = { ...createEmptyTokenStats(), contextUsedTokens: 5000, contextWindow: 200_000 };
    const updated = updateTokenStatsFromResult(stats, { type: 'result', result });
    expect(updated.contextUsedTokens).toBe(5000);
    expect(updated.contextWindow).toBe(200_000);
  });

  it('does not infer occupancy from cumulative tokens', () => {
    const updated = updateTokenStatsFromResult(createEmptyTokenStats(), {
      type: 'result',
      usage: { input_tokens: 50_000, output_tokens: 1000 },
    });
    expect(updated.contextUsedTokens).toBeNull();
    expect(updated.inputTokens).toBe(50_000);
  });
});

it('validates snapshot history removal and reset metadata', () => {
  expect(
    accepts({
      type: 'session_snapshot',
      ...snapshotFields,
      messages: [],
      removedMessageIds: ['older'],
      resetTranscript: true,
    })
  ).toBe(true);
  expect(
    accepts({ type: 'session_snapshot', ...snapshotFields, messages: [], removedMessageIds: [42] })
  ).toBe(false);
  expect(
    accepts({ type: 'session_snapshot', ...snapshotFields, messages: [], resetTranscript: 'yes' })
  ).toBe(false);
});
