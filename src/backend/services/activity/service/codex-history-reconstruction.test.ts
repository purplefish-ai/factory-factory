import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionDataService } from '@/backend/services/session';
import { reconstructFromHistory } from './history-reconstruction';

let tempDir: string;
beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'ff-codex-activity-'));
  vi.stubEnv('CODEX_HOME', tempDir);
  vi.stubEnv('CODEX_SESSIONS_DIR', 'undefined');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tempDir, { recursive: true, force: true });
});

it('rebuilds one prompt from a Codex rollout that records each message twice', async () => {
  const directory = join(tempDir, 'sessions', '2026', '12', '16');
  mkdirSync(directory, { recursive: true });
  const at = (minute: number) => `2026-12-16T10:0${minute}:00.000Z`;
  const lines = [
    { type: 'session_meta', payload: { id: 'dup-session', cwd: '/tmp/work' } },
    { timestamp: at(0), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    {
      timestamp: at(1),
      type: 'event_msg',
      payload: { type: 'user_message', message: 'fix the build', turn_id: 't1' },
    },
    {
      timestamp: at(1),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'fix the build' }],
        internal_chat_message_metadata_passthrough: {
          turn_id: 't1',
          content_item_kinds: ['user.text'],
        },
      },
    },
    {
      timestamp: at(2),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        call_id: 'c1',
        arguments: JSON.stringify({ command: ['bash', '-lc', 'pnpm test'] }),
      },
    },
  ];
  writeFileSync(
    join(directory, 'rollout-dup-session.jsonl'),
    lines.map((line) => JSON.stringify(line)).join('\n')
  );
  const history = await sessionDataService.loadHistoryMessages(
    {
      provider: 'CODEX',
      providerSessionId: 'dup-session',
      claudeAccountId: null,
      codexAccountId: null,
    },
    '/tmp/work'
  );
  expect(history).not.toBeNull();
  const { prompts, turns } = reconstructFromHistory(history ?? [], {
    sessionId: 's1',
    workspaceId: 'w1',
    projectId: 'p1',
    creationSource: 'MANUAL',
    firstSession: false,
    since: new Date('2026-01-01T00:00:00Z'),
    textCertain: true,
  });
  expect(prompts.map((p) => p.text)).toEqual(['fix the build']);
  expect(turns).toHaveLength(1);
  expect(turns[0]?.row.commandSigs).toEqual(['pnpm test']);
});
