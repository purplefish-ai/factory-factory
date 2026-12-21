import { describe, expect, it } from 'vitest';
import { parseClaudeHistory, parseCodexHistory } from './history';

const window = {
  start: Date.parse('2026-01-01T00:00:00Z'),
  end: Date.parse('2026-01-02T00:00:00Z'),
};
const line = (value: unknown) => JSON.stringify(value);

describe('parseClaudeHistory', () => {
  it('separates human prompts from injected ones and counts commands per turn', () => {
    const lines = [
      line({
        type: 'user',
        timestamp: '2026-01-01T10:00:00Z',
        message: { content: 'fix the bug' },
      }),
      line({
        type: 'assistant',
        timestamp: '2026-01-01T10:00:05Z',
        message: {
          id: 'm1',
          content: [
            {
              type: 'tool_use',
              id: 't1',
              name: 'Bash',
              input: { command: 'git status && pnpm test' },
            },
          ],
        },
      }),
      // Same message id again: one assistant message, a second tool call.
      line({
        type: 'assistant',
        timestamp: '2026-01-01T10:00:06Z',
        message: {
          id: 'm1',
          content: [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/x' } }],
        },
      }),
      line({
        type: 'user',
        timestamp: '2026-01-01T10:00:07Z',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
      }),
      line({
        type: 'user',
        timestamp: '2026-01-01T10:05:00Z',
        message: { content: 'looks good\n<!-- factory-factory-pr-event:d1 -->{"x":1}' },
      }),
      line({
        type: 'user',
        isSidechain: true,
        timestamp: '2026-01-01T10:06:00Z',
        message: { content: 'sub' },
      }),
      line({
        type: 'user',
        timestamp: '2025-12-31T10:00:00Z',
        message: { content: 'before window' },
      }),
      'not json',
    ];
    const activity = parseClaudeHistory(lines, window);
    expect(activity.prompts.map((p) => p.origin)).toEqual(['HUMAN', 'PR_EVENT', 'HUMAN']);
    expect(activity.prompts[0]?.text).toBe('fix the bug');
    expect(activity.assistantMessages).toBe(1);
    expect(activity.toolCounts).toEqual({ Bash: 1, Read: 1 });
    expect(activity.turns).toHaveLength(1);
    expect(activity.turns[0]?.signatures).toEqual(['git status', 'pnpm test']);
    expect(activity.malformedLines).toBe(1);
  });
});

describe('parseCodexHistory', () => {
  it('prefers user events, skips injected context and reads shell commands', () => {
    const lines = [
      line({
        timestamp: '2026-01-01T10:00:00Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '<environment_context>x</environment_context>' },
      }),
      line({
        timestamp: '2026-01-01T10:00:01Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'add a test' },
      }),
      line({
        timestamp: '2026-01-01T10:00:02Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'add a test' }],
        },
      }),
      line({
        timestamp: '2026-01-01T10:00:03Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'shell',
          call_id: 'c1',
          arguments: JSON.stringify({ command: ['bash', '-lc', 'git diff && pnpm lint'] }),
        },
      }),
    ];
    const activity = parseCodexHistory(lines, window);
    expect(activity.prompts.map((p) => p.origin)).toEqual(['INJECTED', 'HUMAN']);
    expect(activity.toolCounts).toEqual({ shell: 1 });
    expect(activity.turns[0]?.signatures).toEqual(['git diff', 'pnpm lint']);
  });

  it('reads assistant events, mixed sources and wrapper-style tool input', () => {
    const lines = [
      line({
        timestamp: '2026-01-01T10:00:00Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'one' },
      }),
      line({
        timestamp: '2026-01-01T10:00:01Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: 'done' },
      }),
      line({
        timestamp: '2026-01-01T10:01:00Z',
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'two' }] },
      }),
      line({
        timestamp: '2026-01-01T10:01:02Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          name: 'exec_command',
          call_id: 'c',
          input: 'exec_command({cmd: "git log && pnpm lint"})',
        },
      }),
    ];
    const activity = parseCodexHistory(lines, window);
    expect(activity.prompts.map((p) => p.text)).toEqual(['one', 'two']);
    expect(activity.assistantMessages).toBe(1);
    expect(activity.turns.flatMap((t) => t.signatures)).toEqual(['git log', 'pnpm lint']);
  });
});
