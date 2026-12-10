import { describe, expect, it, vi } from 'vitest';
import { groupAdjacentToolCalls, isToolSequence } from '@/lib/chat-protocol';
import type { SubagentTranscriptUpdate } from '@/shared/acp-protocol/subagents';
import { projectAcpTranscriptUpdates } from './project-acp-transcript';

const FALLBACK_TIMESTAMP = '1970-01-01T00:00:00.000Z';

function createTranscript(): SubagentTranscriptUpdate[] {
  return [
    {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'Inspect the failing tests' },
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'I will inspect them.' },
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Checking the focused failure first.' },
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: ' Then I will inspect the reducer path.' },
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'command-1',
      title: 'Terminal',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'pnpm test' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'command-1',
      title: 'Terminal',
      kind: 'execute',
      status: 'completed',
      rawOutput: 'All focused tests passed',
    },
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'The focused tests pass.' },
    },
  ];
}

describe('projectAcpTranscriptUpdates', () => {
  it('applies directed message snapshots and chunks without attributing them to the user', () => {
    const messages = projectAcpTranscriptUpdates([
      {
        sessionUpdate: 'session_message_chunk',
        messageId: 'task',
        content: { type: 'text', text: 'Initial' },
      },
      {
        sessionUpdate: 'session_message',
        messageId: 'task',
        senderSessionId: 'parent',
        content: [{ type: 'text', text: 'Review' }],
      },
      {
        sessionUpdate: 'session_message_chunk',
        messageId: 'task',
        content: { type: 'text', text: ' output' },
      },
      { sessionUpdate: 'session_message', messageId: 'task', recipientSessionId: 'child' },
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Starting' },
      },
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      source: 'agent',
      text: 'Review output',
      message: { type: 'system', subtype: 'session_message' },
    });
  });

  it('clears earlier directed content only when an explicit clearing snapshot arrives', () => {
    const messages = projectAcpTranscriptUpdates([
      {
        sessionUpdate: 'session_message_chunk',
        messageId: 'steps',
        content: { type: 'text', text: 'Old' },
      },
      { sessionUpdate: 'session_message', messageId: 'steps', content: null },
      {
        sessionUpdate: 'session_message_chunk',
        messageId: 'steps',
        content: { type: 'text', text: 'New' },
      },
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ source: 'agent', text: 'New' });
  });

  it.each([undefined, null, 'reply-1'])(
    'joins streamed text chunks into one formatted reply with message ID %s',
    (messageId) => {
      const messages = projectAcpTranscriptUpdates(
        ['I', '’m', ' using', ' **Iron', ' Fil', 'let**', '’s ship', '-change', ' workflow.'].map(
          (text) => ({
            sessionUpdate: 'agent_message_chunk',
            messageId,
            content: { type: 'text', text },
          })
        )
      );

      expect(messages).toHaveLength(1);
      expect(messages[0]?.message?.message?.content).toEqual([
        { type: 'text', text: 'I’m using **Iron Fillet**’s ship-change workflow.' },
      ]);
      expect(messages[0]?.order).toBe(0);
    }
  );

  it('keeps distinct provider messages separate', () => {
    const messages = projectAcpTranscriptUpdates([
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'reply-1',
        content: { type: 'text', text: 'First' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'reply-1',
        content: { type: 'text', text: ' reply.' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'reply-2',
        content: { type: 'text', text: 'Second reply.' },
      },
    ]);

    expect(messages.map((message) => message.message?.message?.content)).toEqual([
      [{ type: 'text', text: 'First reply.' }],
      [{ type: 'text', text: 'Second reply.' }],
    ]);
    expect(messages.map((message) => message.order)).toEqual([0, 2]);
  });

  it.each<SubagentTranscriptUpdate>([
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } },
    { sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read', status: 'pending' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'pending' },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Continue' } },
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'image', data: 'x', mimeType: 'image/png' },
    },
  ])('ends a streamed reply at a $sessionUpdate boundary', (boundary) => {
    const chunk = (text: string): SubagentTranscriptUpdate => ({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    });
    const messages = projectAcpTranscriptUpdates([
      chunk('Before'),
      chunk(' boundary.'),
      boundary,
      chunk('After'),
      chunk(' boundary.'),
    ]);

    expect(
      messages
        .filter((message) => message.message?.type === 'assistant')
        .map((message) => message.message?.message?.content)
    ).toEqual([
      [{ type: 'text', text: 'Before boundary.' }],
      [{ type: 'text', text: 'After boundary.' }],
    ]);
  });

  it('projects transcript updates through the chat model in stable order', () => {
    const updates = createTranscript();

    const messages = projectAcpTranscriptUpdates(updates);

    expect(messages.map((message) => message.source)).toEqual([
      'user',
      'agent',
      'agent',
      'agent',
      'agent',
      'agent',
    ]);
    expect(messages.map((message) => message.order)).toEqual([0, 1, 2, 4, 7, 8]);
    expect(messages.map((message) => message.id)).toEqual([
      'subagent-message-0-0',
      'subagent-message-1-1',
      'subagent-message-2-2',
      'subagent-message-4-3',
      'subagent-message-7-4',
      'subagent-message-8-5',
    ]);
    expect(messages.every((message) => message.timestamp === FALLBACK_TIMESTAMP)).toBe(true);
    expect(messages[0]).toEqual({
      id: 'subagent-message-0-0',
      source: 'user',
      text: 'Inspect the failing tests',
      timestamp: FALLBACK_TIMESTAMP,
      order: 0,
    });

    const reasoningMessages = messages.filter(
      (message) =>
        message.message?.type === 'stream_event' &&
        message.message.event?.type === 'content_block_start' &&
        message.message.event.content_block.type === 'thinking'
    );
    expect(reasoningMessages).toHaveLength(1);
    expect(reasoningMessages[0]?.message?.event).toEqual({
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'thinking',
        thinking: 'Checking the focused failure first. Then I will inspect the reducer path.',
      },
    });

    const grouped = groupAdjacentToolCalls(messages);
    const toolSequence = grouped.find(isToolSequence);
    expect(toolSequence?.pairedCalls).toEqual([
      {
        id: 'command-1',
        name: 'Terminal',
        input: { command: 'pnpm test' },
        status: 'success',
        result: { content: 'All focused tests passed', isError: false },
      },
    ]);
  });

  it('is deterministic when the same ordered pages are recombined', () => {
    const updates = createTranscript();
    const pages = [updates.slice(0, 2), updates.slice(2, 5), updates.slice(5)];

    const firstProjection = projectAcpTranscriptUpdates(updates);
    const recombinedProjection = projectAcpTranscriptUpdates([
      ...pages[0]!,
      ...pages[1]!,
      ...pages[2]!,
    ]);

    expect(recombinedProjection).toEqual(firstProjection);
  });

  it('does not coerce non-text user content into composer messages', () => {
    const updates: SubagentTranscriptUpdate[] = [
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'image', data: 'encoded-image', mimeType: 'image/png' },
      },
      {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'resource',
          resource: { uri: 'file:///notes.txt', text: 'hidden resource text' },
        },
      },
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'Keep this user text' },
      },
    ];

    expect(projectAcpTranscriptUpdates(updates)).toEqual([
      {
        id: 'subagent-message-2-0',
        source: 'user',
        text: 'Keep this user text',
        timestamp: FALLBACK_TIMESTAMP,
        order: 2,
      },
    ]);
  });

  it('does not seed a reasoning message for an empty thought chunk', () => {
    const updates: SubagentTranscriptUpdate[] = [
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '' },
      },
    ];

    expect(projectAcpTranscriptUpdates(updates)).toEqual([]);
  });

  it('projects every requested historical message beyond the live renderer window', () => {
    const updates: SubagentTranscriptUpdate[] = Array.from({ length: 1001 }, (_, index) => ({
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: `Historical message ${index}` },
    }));

    const messages = projectAcpTranscriptUpdates(updates);

    expect(messages).toHaveLength(1001);
    expect(messages[0]?.text).toBe('Historical message 0');
    expect(messages.at(-1)?.text).toBe('Historical message 1000');
  });

  it('visits collected messages a bounded number of times for a tool-heavy page', () => {
    const updates: SubagentTranscriptUpdate[] = [];
    for (let index = 0; index < 250; index += 1) {
      updates.push(
        {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: `Turn ${index}` },
        },
        {
          sessionUpdate: 'tool_call',
          toolCallId: `tool-${index}`,
          title: 'Read',
          status: 'pending',
          rawInput: { path: `src/${index}.ts` },
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: `tool-${index}`,
          status: 'completed',
          rawOutput: 'done',
        }
      );
    }

    // Count actual traversal work rather than making a timing assertion. Rebuilding
    // retained-ID maps over the growing page makes this quadratic.
    let visitedMessages = 0;
    const originalMap = Array.prototype.map;
    const mapSpy = vi.spyOn(Array.prototype, 'map').mockImplementation(function (
      this: unknown[],
      ...args: Parameters<typeof originalMap>
    ) {
      const first = this[0];
      if (first && typeof first === 'object' && 'source' in first && 'order' in first) {
        visitedMessages += this.length;
      }
      return originalMap.apply(this, args);
    });
    let messages: ReturnType<typeof projectAcpTranscriptUpdates>;
    try {
      messages = projectAcpTranscriptUpdates(updates);
    } finally {
      mapSpy.mockRestore();
    }

    expect(messages).toHaveLength(750);
    expect(messages.at(-1)?.message?.message?.content).toEqual([
      { type: 'tool_result', tool_use_id: 'tool-249', content: 'done' },
    ]);
    expect(visitedMessages).toBeLessThan(updates.length * 4);
  });

  it('keeps reasoning sequences separate around ignored content and tool updates', () => {
    const updates: SubagentTranscriptUpdate[] = [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'First' } },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: ' thought' } },
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'image', data: 'x', mimeType: 'image/png' },
      },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Second' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'missing', status: 'pending' },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Third' } },
    ];
    const messages = projectAcpTranscriptUpdates(updates);
    expect(messages.map((message) => message.order)).toEqual([0, 3, 6]);
    expect(messages.map((message) => message.message?.event)).toEqual([
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'First thought' },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'Second' },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'Third' },
      },
    ]);
  });

  it('preserves reused tool IDs, terminal content, and partial update behavior', () => {
    const updates: SubagentTranscriptUpdate[] = [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'reused',
        title: 'Read',
        status: 'pending',
        rawInput: { path: 'first.ts' },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'reused',
        status: 'in_progress',
        rawInput: { path: 'refined.ts' },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'reused',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'First result' } }],
        rawOutput: 'fallback',
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'reused',
        title: 'Read',
        status: 'failed',
        rawInput: { path: 'second.ts' },
        rawOutput: { problem: 'missing' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'duplicate',
        content: { type: 'text', text: 'One' },
      },
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'duplicate',
        content: { type: 'text', text: 'Two' },
      },
    ];
    const messages = projectAcpTranscriptUpdates(updates);
    expect(messages.map((message) => message.order)).toEqual([0, 5, 6, 8, 9]);
    expect(
      messages.map((message) => {
        const event = message.message?.event;
        return event?.type === 'content_block_start' ? event.content_block : undefined;
      })
    ).toEqual([
      { type: 'tool_use', id: 'reused', name: 'Read', input: { path: 'refined.ts' } },
      undefined,
      { type: 'tool_use', id: 'reused', name: 'Read', input: { path: 'second.ts' } },
      undefined,
      undefined,
    ]);
    expect(messages.map((message) => message.message?.message?.content)).toEqual([
      undefined,
      [{ type: 'tool_result', tool_use_id: 'reused', content: 'First result' }],
      undefined,
      [
        {
          type: 'tool_result',
          tool_use_id: 'reused',
          content: '{"problem":"missing"}',
          is_error: true,
        },
      ],
      [{ type: 'text', text: 'OneTwo' }],
    ]);
  });

  it('isolates projections of independent pages with reused reasoning indexes', () => {
    const firstPage: SubagentTranscriptUpdate[] = [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Earlier' } },
    ];
    const secondPage: SubagentTranscriptUpdate[] = [
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Later' } },
    ];
    const first = projectAcpTranscriptUpdates(firstPage);
    const second = projectAcpTranscriptUpdates(secondPage);
    expect(first[0]?.message?.event).toMatchObject({
      content_block: {
        type: 'thinking',
        thinking: 'Earlier',
      },
    });
    expect(second[0]?.message?.event).toMatchObject({
      content_block: {
        type: 'thinking',
        thinking: 'Later',
      },
    });
    expect(projectAcpTranscriptUpdates(firstPage)).toEqual(first);
  });
});
