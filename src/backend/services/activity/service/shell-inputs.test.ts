import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/shared/acp-protocol';
import { shellInputsSince } from './shell-inputs';

const agent = (timestamp: string, message: unknown): ChatMessage =>
  ({ id: timestamp, source: 'agent', timestamp, order: 0, message }) as ChatMessage;

describe('shellInputsSince', () => {
  it('collects shell tool inputs from streamed and assembled messages after the turn start', () => {
    const transcript = [
      agent('2026-01-01T00:00:00.000Z', {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          content_block: { type: 'tool_use', name: 'Bash', input: { command: 'old command' } },
        },
      }),
      agent('2026-01-01T00:10:00.000Z', {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          content_block: { type: 'tool_use', name: 'Bash', input: { command: 'git status' } },
        },
      }),
      agent('2026-01-01T00:11:00.000Z', {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', name: 'shell', input: { command: ['bash', '-lc', 'pnpm check'] } },
            { type: 'tool_use', name: 'Read', input: { file_path: '/secret' } },
            { type: 'text', text: 'assistant prose is never read' },
          ],
        },
      }),
      { id: 'u', source: 'user', timestamp: '2026-01-01T00:12:00.000Z', text: 'ls', order: 0 },
    ] as ChatMessage[];
    expect(shellInputsSince(transcript, new Date('2026-01-01T00:05:00.000Z'))).toEqual([
      'git status',
      'pnpm check',
    ]);
  });

  it('orders matches by their own counter so the transcript need not be sorted', () => {
    const tool = (order: number, command: string) =>
      ({
        id: String(order),
        source: 'agent',
        timestamp: '2026-01-01T00:10:00.000Z',
        order,
        message: {
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            content_block: { type: 'tool_use', name: 'Bash', input: { command } },
          },
        },
      }) as unknown as ChatMessage;
    expect(
      shellInputsSince([tool(3, 'third'), tool(1, 'first'), tool(2, 'second')], new Date(0))
    ).toEqual(['first', 'second', 'third']);
  });

  it("runs a shell wrapper's script but keeps other programs' flags as words", () => {
    const tool = (order: number, command: string[]) =>
      ({
        id: String(order),
        source: 'agent',
        timestamp: '2026-01-01T00:10:00.000Z',
        order,
        message: {
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            content_block: { type: 'tool_use', name: 'shell', input: { command } },
          },
        },
      }) as unknown as ChatMessage;
    expect(
      shellInputsSince(
        [
          tool(1, ['/bin/bash', '-lc', 'pnpm test']),
          tool(2, ['git', '-c', 'user.name=Alice', 'status']),
        ],
        new Date(0)
      )
    ).toEqual(['pnpm test', 'git -c user.name=Alice status']);
  });
});
