import { describe, expect, it, vi } from 'vitest';
import type { AgentMessage, ChatMessage } from '@/lib/chat-protocol';
import {
  filterDuplicateResultMessages,
  groupAdjacentToolCalls,
  isToolSequence,
} from '@/lib/chat-protocol';
import { createIncrementalChatGrouper } from './incremental-chat-grouping';
import { resolveRendererTranscript } from './reducer/renderer-indexes';

// Records how many messages each regroup scans, to tell full rebuilds from tail updates.
const groupedInputLengths = vi.hoisted((): number[] => []);
vi.mock('@/lib/chat-protocol', async () => {
  const actual = await vi.importActual<typeof import('@/lib/chat-protocol')>('@/lib/chat-protocol');
  return {
    ...actual,
    groupAdjacentToolCalls: (...args: Parameters<typeof actual.groupAdjacentToolCalls>) => {
      const [messages] = args;
      groupedInputLengths.push(messages.length);
      return actual.groupAdjacentToolCalls(...args);
    },
  };
});

const timestamp = '2026-09-08T00:00:00.000Z';

function user(id: string, order: number): ChatMessage {
  return { id, source: 'user', text: id, timestamp, order };
}

function assistant(id: string, text: string, order: number): ChatMessage {
  return {
    id,
    source: 'agent',
    message: {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text }] },
    },
    timestamp,
    order,
  };
}

function toolUse(messageId: string, toolUseId: string, order: number): ChatMessage {
  const message: AgentMessage = {
    type: 'stream_event',
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: toolUseId,
        name: 'Read',
        input: { file_path: `${messageId}.ts` },
      },
    },
  };
  return { id: messageId, source: 'agent', message, timestamp, order };
}

function toolResult(
  messageId: string,
  toolUseId: string,
  order: number,
  content = `${messageId} result`
): ChatMessage {
  const message: AgentMessage = {
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: false }],
    },
  };
  return { id: messageId, source: 'agent', message, timestamp, order };
}

function result(id: string, text: string, order: number): ChatMessage {
  return {
    id,
    source: 'agent',
    message: { type: 'result', result: text },
    timestamp,
    order,
  };
}

function oracle(messages: ChatMessage[], filterDuplicateResults = false) {
  return groupAdjacentToolCalls(
    filterDuplicateResults ? filterDuplicateResultMessages(messages) : messages
  );
}

function toolSequences(messages: ReturnType<typeof oracle>) {
  return messages.filter(isToolSequence);
}

describe('createIncrementalChatGrouper', () => {
  it.each([false, true])(
    'does not read messages again for unchanged input (filterDuplicateResults: %s)',
    (filterDuplicateResults) => {
      let messageReads = 0;
      const history = Array.from({ length: 1000 }, (_, index) => user(`user-${index}`, index));
      const trackReads = (messages: ChatMessage[]) =>
        new Proxy(messages, {
          get(target, property, receiver) {
            if (typeof property === 'string' && /^\d+$/.test(property)) {
              messageReads += 1;
            }
            return Reflect.get(target, property, receiver);
          },
        });
      const messages = trackReads(history);
      const grouper = createIncrementalChatGrouper({ filterDuplicateResults });
      const first = grouper.group(messages);
      expect(first).toEqual(history);
      expect(messageReads).toBeGreaterThan(0);

      messageReads = 0;
      expect(grouper.group(messages)).toBe(first);
      expect(messageReads).toBe(0);

      // An equivalent new array still needs preparation, then becomes the cached input.
      const copiedMessages = trackReads([...history]);
      expect(grouper.group(copiedMessages)).toBe(first);
      expect(messageReads).toBeGreaterThan(0);
      messageReads = 0;
      expect(grouper.group(copiedMessages)).toBe(first);
      expect(messageReads).toBe(0);
    }
  );

  it('detects in-place truncation and caches the empty input', () => {
    const grouper = createIncrementalChatGrouper();
    const messages = [user('first', 0), user('second', 1)];
    const first = grouper.group(messages);

    messages.length = 1;
    expect(grouper.group(messages)).toEqual([messages[0]]);
    expect(first).toHaveLength(2);
    messages.length = 0;
    const empty = grouper.group(messages);
    expect(empty).toEqual([]);
    expect(grouper.group(messages)).toBe(empty);
  });

  it('keeps completed historical tool groups stable while the final text streams', () => {
    const grouper = createIncrementalChatGrouper();
    const history = [
      user('user', 0),
      toolUse('tool-use', 'call', 1),
      toolResult('tool-result', 'call', 2),
    ];
    const first = grouper.group([...history, assistant('answer', 'hel', 3)]);
    const firstCopy = structuredClone(first);
    const secondMessages = [...history, assistant('answer', 'hello', 3)];
    const second = grouper.group(secondMessages);

    expect(second).toEqual(oracle(secondMessages));
    expect(toolSequences(second)[0]).toBe(toolSequences(first)[0]);
    expect(second.at(-1)).toBe(secondMessages.at(-1));
    expect(first).toEqual(firstCopy);
  });

  it('recomputes a pending group when its result arrives after assistant text', () => {
    const grouper = createIncrementalChatGrouper();
    const completed = [
      toolUse('completed-use', 'completed', 0),
      toolResult('completed-result', 'completed', 1),
      assistant('between', 'between', 2),
    ];
    const pending = toolUse('pending-use', 'pending', 3);
    const trailingText = assistant('trailing', 'working', 4);
    const first = grouper.group([...completed, pending, trailingText]);
    const nextMessages = [
      ...completed,
      pending,
      trailingText,
      toolResult('late-result', 'pending', 5),
    ];
    const second = grouper.group(nextMessages);

    expect(second).toEqual(oracle(nextMessages));
    expect(toolSequences(second)[0]).toBe(toolSequences(first)[0]);
    expect(toolSequences(second)[1]).not.toBe(toolSequences(first)[1]);
    expect(toolSequences(second)[1]?.pairedCalls[0]?.status).toBe('success');
  });

  it('pairs late results in occurrence order when tool IDs are reused', () => {
    const grouper = createIncrementalChatGrouper();
    const firstUse = toolUse('use-1', 'reused', 0);
    const firstText = assistant('text-1', 'one', 1);
    const secondUse = toolUse('use-2', 'reused', 2);
    const secondText = assistant('text-2', 'two', 3);

    grouper.group([firstUse, firstText, secondUse, secondText]);
    const afterFirstMessages = [
      firstUse,
      firstText,
      secondUse,
      secondText,
      toolResult('result-1', 'reused', 4, 'first'),
    ];
    const afterFirst = grouper.group(afterFirstMessages);
    const afterFirstCopy = structuredClone(afterFirst);
    const afterSecondMessages = [
      ...afterFirstMessages,
      toolResult('result-2', 'reused', 5, 'second'),
    ];
    const afterSecond = grouper.group(afterSecondMessages);

    expect(afterFirst).toEqual(oracle(afterFirstMessages));
    expect(afterSecond).toEqual(oracle(afterSecondMessages));
    expect(toolSequences(afterSecond)[0]).toBe(toolSequences(afterFirst)[0]);
    expect(
      toolSequences(afterSecond).map((sequence) => sequence.pairedCalls[0]?.result?.content)
    ).toEqual(['first', 'second']);
    expect(afterFirst).toEqual(afterFirstCopy);
  });

  it('detects repeated in-place appends without aliasing either snapshot input', () => {
    const grouper = createIncrementalChatGrouper();
    const messages = [
      toolUse('stable-use', 'stable', 0),
      toolResult('stable-result', 'stable', 1),
      assistant('first-text', 'first', 2),
    ];
    const first = grouper.group(messages);
    const stableGroup = toolSequences(first)[0];

    messages.push(assistant('second-text', 'second', 3));
    const second = grouper.group(messages);
    expect(second).toEqual(oracle(messages));
    expect(toolSequences(second)[0]).toBe(stableGroup);

    messages.push(assistant('third-text', 'third', 4));
    const third = grouper.group(messages);
    expect(third).toEqual(oracle(messages));
    expect(toolSequences(third)[0]).toBe(stableGroup);
    expect(third.at(-1)).toBe(messages.at(-1));
  });

  it('does not regroup a consumed late result into a following orphan-result sequence', () => {
    const grouper = createIncrementalChatGrouper();
    const initialMessages = [
      toolUse('use-a', 'call-a', 0),
      assistant('boundary', 'working', 1),
      toolResult('late-a', 'call-a', 2),
      toolResult('orphan-b', 'call-b', 3),
    ];
    const initial = grouper.group(initialMessages);
    const initialCopy = structuredClone(initial);
    const nextMessages = [...initialMessages, toolUse('use-c', 'call-c', 4)];
    const next = grouper.group(nextMessages);

    expect(next).toEqual(oracle(nextMessages));
    expect(toolSequences(next).at(-1)?.id).toBe('tool-seq-orphan-b');
    expect(initial).toEqual(initialCopy);
  });

  it('falls back when a reused ID rewind crosses another call late result', () => {
    const grouper = createIncrementalChatGrouper();
    const initialMessages = [
      toolUse('use-b', 'call-b', 0),
      assistant('boundary-b', 'working', 1),
      toolUse('use-a-1', 'call-a', 2),
      assistant('boundary-a-1', 'working', 3),
      toolResult('late-b', 'call-b', 4),
      toolUse('use-a-2', 'call-a', 5),
      assistant('boundary-a-2', 'working', 6),
      toolResult('result-a-1', 'call-a', 7),
      assistant('after-a-1', 'still working', 8),
    ];
    grouper.group(initialMessages);
    const nextMessages = [...initialMessages, toolResult('result-a-2', 'call-a', 9)];

    expect(grouper.group(nextMessages)).toEqual(oracle(nextMessages));
  });

  it('stays equivalent through prepend, window trim, replay, reset, and reorder updates', () => {
    const grouper = createIncrementalChatGrouper();
    const stableToolUse = toolUse('stable-use', 'stable', 2);
    const stableToolResult = toolResult('stable-result', 'stable', 3);
    const stableText = assistant('stable-text', 'done', 4);
    const window = [stableToolUse, stableToolResult, stableText];
    const initial = grouper.group(window);
    const initialToolGroup = toolSequences(initial)[0];

    const prepended = [user('older-0', 0), user('older-1', 1), ...window];
    const afterPrepend = grouper.group(prepended);
    expect(afterPrepend).toEqual(oracle(prepended));
    expect(toolSequences(afterPrepend)[0]).toBe(initialToolGroup);

    const trimmed = prepended.slice(1);
    const afterTrim = grouper.group(trimmed);
    expect(afterTrim).toEqual(oracle(trimmed));
    expect(toolSequences(afterTrim)[0]).toBe(initialToolGroup);

    const replayed = trimmed.map((message) => ({ ...message }));
    expect(grouper.group(replayed)).toEqual(oracle(replayed));
    expect(grouper.group([])).toEqual([]);
    expect(grouper.group([replayed[2]!, replayed[0]!, replayed[1]!])).toEqual(
      oracle([replayed[2]!, replayed[0]!, replayed[1]!])
    );
  });

  it('optionally preserves main-chat duplicate result filtering', () => {
    const messages = [assistant('answer', 'same', 0), result('result', 'same', 1)];

    expect(createIncrementalChatGrouper().group(messages)).toEqual(oracle(messages));
    expect(createIncrementalChatGrouper({ filterDuplicateResults: true }).group(messages)).toEqual(
      oracle(messages, true)
    );
  });

  it('regroups only the tail between renderer window trims and matches a full rebuild', () => {
    const limit = 100;
    const grouper = createIncrementalChatGrouper({ filterDuplicateResults: true });
    let window: ChatMessage[] = [];
    let fullRegroups = 0;
    for (let order = 0; order < 400; order += 1) {
      const turn = Math.floor(order / 4);
      const message = [
        user(`user-${turn}`, order),
        toolUse(`tool-${turn}`, `call-${turn}`, order),
        toolResult(`result-${turn}`, `call-${turn}`, order),
        assistant(`assistant-${turn}`, `done ${turn}`, order),
      ][order % 4] as ChatMessage;
      const previousStart = window[0];
      window = resolveRendererTranscript(window, [...window, message], limit).retained;

      groupedInputLengths.length = 0;
      const grouped = grouper.group(window);
      const scanned = Math.max(...groupedInputLengths);
      expect(grouped).toEqual(oracle(window, true));
      if (window[0] !== (previousStart ?? message)) {
        fullRegroups += 1;
        expect(scanned).toBe(window.length);
      } else if (window.length > 4) {
        expect(scanned).toBeLessThan(4);
      }
    }
    expect(fullRegroups).toBeGreaterThan(1);
    expect(fullRegroups).toBeLessThan(40);
  });
});

describe('history page boundaries', () => {
  it('keeps the existing tool group key when a page adds adjacent older tools', () => {
    const current = toolUse('current', 'tool-current', 2);
    const earlier = toolUse('earlier', 'tool-earlier', 0);
    const grouper = createIncrementalChatGrouper({ groupBoundaries: new Set(['current']) });
    const before = grouper.group([current]);
    const next = grouper.group([earlier, toolResult('older-result', 'tool-earlier', 1), current]);
    expect(next.map((item) => item.id)).toEqual(['tool-seq-earlier', before[0]?.id]);
    expect(toolSequences(next)[1]?.pairedCalls[0]?.id).toBe('tool-current');
  });

  it('pairs late results across a page boundary while keeping separate groups', () => {
    const grouper = createIncrementalChatGrouper({ groupBoundaries: new Set(['current']) });
    const next = grouper.group([
      toolUse('earlier', 'tool-earlier', 0),
      toolUse('current', 'tool-current', 1),
      toolResult('late', 'tool-earlier', 2),
    ]);
    expect(next.map((item) => item.id)).toEqual(['tool-seq-earlier', 'tool-seq-current']);
    expect(toolSequences(next)[0]?.pairedCalls[0]?.status).toBe('success');
  });
});

it('carries page boundaries through hidden thinking rows', () => {
  const thinking: ChatMessage = {
    id: 'thinking',
    source: 'agent',
    order: 1,
    timestamp,
    message: {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Hidden reasoning' }] },
    },
  };
  const grouper = createIncrementalChatGrouper({ groupBoundaries: new Set(['thinking']) });
  const current = toolUse('current', 'tool-current', 2);
  expect(grouper.group([thinking, current]).map((item) => item.id)).toEqual(['tool-seq-current']);
  expect(
    grouper.group([toolUse('older', 'tool-older', 0), thinking, current]).map((item) => item.id)
  ).toEqual(['tool-seq-older', 'tool-seq-current']);
});

it('keeps a page boundary at a result separating tool runs', () => {
  const grouper = createIncrementalChatGrouper({
    filterDuplicateResults: true,
    groupBoundaries: new Set(['duplicate']),
  });
  const messages = [
    assistant('response', 'Done', 0),
    toolUse('older', 'tool-older', 1),
    result('duplicate', 'Done', 2),
    toolUse('current', 'tool-current', 3),
  ];
  expect(grouper.group(messages).map((item) => item.id)).toEqual([
    'response',
    'tool-seq-older',
    'duplicate',
    'tool-seq-current',
  ]);
});

it('keeps a previously visible result at a page boundary when older text duplicates it', () => {
  const current = result('current-result', 'Done', 2);
  const grouper = createIncrementalChatGrouper({
    filterDuplicateResults: true,
    groupBoundaries: new Set(['current-result']),
  });
  expect(grouper.group([current]).map((item) => item.id)).toEqual(['current-result']);
  expect(
    grouper.group([assistant('older-response', 'Done', 1), current]).map((item) => item.id)
  ).toEqual(['older-response', 'current-result']);
});

it('projects hidden page boundaries into separate tool groups with duplicate filtering enabled', () => {
  const hidden: ChatMessage = {
    id: 'hidden-boundary',
    source: 'agent',
    order: 1,
    timestamp,
    message: {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Reasoning' }] },
    },
  };
  const current = toolUse('current-tool', 'current-call', 2);
  const response = result('visible-result', 'Done', 3);
  const grouper = createIncrementalChatGrouper({
    filterDuplicateResults: true,
    groupBoundaries: new Set([hidden.id]),
  });
  const before = grouper.group([hidden, current, response]);
  expect(before.map((entry) => entry.id)).toEqual(['tool-seq-current-tool', 'visible-result']);
  const after = grouper.group([toolUse('older-tool', 'older-call', 0), hidden, current, response]);
  expect(after.map((entry) => entry.id)).toEqual([
    'tool-seq-older-tool',
    before[0]?.id,
    'visible-result',
  ]);
  expect(
    toolSequences(after).map((sequence) => sequence.pairedCalls.map((call) => call.id))
  ).toEqual([['older-call'], ['current-call']]);
});

it('streams across paged history without regrouping, then handles edits and late results', () => {
  const options = { filterDuplicateResults: true, groupBoundaries: new Set(['pending']) };
  const grouper = createIncrementalChatGrouper(options);
  const history = [
    assistant('answer', 'done', 0),
    result('duplicate', 'done', 1),
    toolUse('older', 'old', 2),
    toolUse('pending', 'call', 3),
  ];
  const first = grouper.group([...history, assistant('tail', 'a', 4)]);
  const copy = structuredClone(first);
  groupedInputLengths.length = 0;
  for (const text of ['ab', 'abc']) {
    const tail = assistant('tail', text, 4);
    const streamed = grouper.group([...history, tail]);
    expect(streamed).toEqual([...first.slice(0, -1), tail]);
    expect(streamed[2]).toBe(first[2]);
  }
  expect(groupedInputLengths).toEqual([]);
  expect(first).toEqual(copy);

  const edited = [
    assistant('answer', 'changed', 0),
    ...history.slice(1),
    assistant('tail', 'abcd', 4),
  ];
  expect(grouper.group(edited)).toEqual(createIncrementalChatGrouper(options).group(edited));
  const late = [...edited, toolResult('late', 'call', 5)];
  expect(grouper.group(late)).toEqual(createIncrementalChatGrouper(options).group(late));
});
