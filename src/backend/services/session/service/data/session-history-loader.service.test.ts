import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configService } from '@/backend/services/config.service';
import { claudeAccountService } from '@/backend/services/session/service/accounts/claude-account-composition';
import { processAttachmentsAndBuildContent } from '@/backend/services/session/service/attachments/attachment-processing';
import { combineBatchContents } from '@/backend/services/session/service/dispatch/session-dispatch-batch';
import { buildTranscriptFromHistory } from '@/backend/services/session/service/store/session-transcript';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { MAX_IMAGE_SIZE } from '@/shared/attachment-limits';
import { loadProviderHistoryTranscript } from './provider-history-transcript-loader';
import { claudeSessionHistoryLoaderService } from './session-history-loader.service';

function encodeProjectPath(cwd: string): string {
  const windowsPathMatch = cwd.match(/^([A-Za-z]):[\\/]/);
  if (windowsPathMatch) {
    const driveLetter = windowsPathMatch[1];
    const rest = cwd.slice(2);
    return `${driveLetter}${rest.replace(/[\\/]/g, '-')}`;
  }

  return cwd.replace(/\//g, '-');
}

function writeSessionFile(params: {
  claudeConfigDir: string;
  cwd: string;
  providerSessionId: string;
  entries: Array<Record<string, unknown> | string>;
}): string {
  const projectDir = join(params.claudeConfigDir, 'projects', encodeProjectPath(params.cwd));
  mkdirSync(projectDir, { recursive: true });

  const sessionFilePath = join(projectDir, `${params.providerSessionId}.jsonl`);
  const lines = params.entries.map((entry) =>
    typeof entry === 'string' ? entry : JSON.stringify(entry)
  );
  writeFileSync(sessionFilePath, lines.join('\n'), 'utf-8');
  return sessionFilePath;
}

describe('claudeSessionHistoryLoaderService', () => {
  let tempDir: string;
  let originalClaudeConfigDir: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ff-claude-history-'));
    originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = tempDir;
    configService.reload();
  });

  afterEach(() => {
    if (typeof originalClaudeConfigDir === 'string') {
      process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
    } else {
      Reflect.deleteProperty(process.env, 'CLAUDE_CONFIG_DIR');
    }
    configService.reload();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('skips loading when providerSessionId is missing', async () => {
    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId: null,
      workingDir: '/tmp/work',
    });

    expect(result).toEqual({ status: 'skipped', reason: 'missing_provider_session_id' });
  });

  it('skips loading when providerSessionId is unsafe', async () => {
    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId: '../../etc/passwd',
      workingDir: '/tmp/work',
    });

    expect(result).toEqual({ status: 'skipped', reason: 'invalid_provider_session_id' });
  });

  it('looks up a conversation only within its selected Claude profile', async () => {
    const providerSessionId = 'same-conversation-id';
    const workingDir = '/work';
    const configDir = join(tempDir, 'work-profile');
    for (const [dir, content] of [
      [tempDir, 'Native'],
      [configDir, 'Work'],
    ] as const) {
      writeSessionFile({
        claudeConfigDir: dir,
        cwd: workingDir,
        providerSessionId,
        entries: [{ type: 'user', message: { role: 'user', content } }],
      });
    }
    expect(
      await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir,
        configDir,
      })
    ).toMatchObject({ status: 'loaded', history: [{ content: 'Work' }] });
  });

  it('keeps the selected Claude profile during the cross-project fallback scan', async () => {
    const providerSessionId = 'native-only-conversation';
    const configDir = join(tempDir, 'work-profile');
    const history = [{ type: 'user', message: { role: 'user', content: 'Original project' } }];
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd: '/old-project',
      providerSessionId,
      entries: history,
    });
    writeSessionFile({
      claudeConfigDir: configDir,
      cwd: '/other-project',
      providerSessionId: 'unrelated',
      entries: history,
    });

    await expect(
      claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: '/new-project',
      })
    ).resolves.toMatchObject({ status: 'loaded' });
    await expect(
      claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: '/new-project',
        configDir,
      })
    ).resolves.toEqual({ status: 'not_found' });
  });

  it('reports unavailable history for an unlinked Claude profile without searching Native default', async () => {
    const providerSessionId = 'unlinked-conversation';
    const workingDir = '/work';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd: workingDir,
      providerSessionId,
      entries: [{ type: 'user', message: { role: 'user', content: 'Native-only history' } }],
    });
    const profile = vi
      .spyOn(claudeAccountService, 'getHistoryContext')
      .mockRejectedValue(new Error('Link this Claude account'));
    try {
      await expect(
        claudeSessionHistoryLoaderService.loadSessionHistory({
          providerSessionId,
          workingDir,
          accountId: 'work',
        })
      ).resolves.toEqual({ status: 'not_found' });
      await expect(
        loadProviderHistoryTranscript(
          'session',
          {
            provider: 'CLAUDE',
            providerSessionId,
            providerMetadata: null,
            claudeAccountId: 'work',
            workspace: { worktreePath: workingDir },
          },
          providerSessionId,
          () => true
        )
      ).resolves.toEqual({ status: 'not_found' });
    } finally {
      profile.mockRestore();
    }
  });

  it('parses only lines containing onlyLinesContaining, keeping line-based timestamps', async () => {
    const providerSessionId = 'session-marker-scan';
    const marker = '<!-- factory-factory-pr-event:delivery-1 -->';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd: '/work',
      providerSessionId,
      entries: [
        { type: 'user', message: { role: 'user', content: 'unrelated prompt' } },
        { type: 'assistant', message: { role: 'assistant', content: 'unrelated reply' } },
        { type: 'user', message: { role: 'user', content: `${marker}\nPR update` } },
        {
          type: 'user',
          isMeta: true,
          message: { role: 'user', content: marker },
        },
      ],
    });

    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    let result: Awaited<ReturnType<typeof claudeSessionHistoryLoaderService.loadSessionHistory>>;
    try {
      result = await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: '/work',
        onlyLinesContaining: marker,
      });
    } finally {
      now.mockRestore();
    }

    // Matching lines keep their eligibility rules and line-based timestamps.
    expect(result).toEqual({
      status: 'loaded',
      filePath: expect.any(String),
      history: [
        {
          type: 'user',
          content: `${marker}\nPR update`,
          timestamp: new Date(1_000_003).toISOString(),
        },
      ],
    });
  });

  it('loads and parses history from Claude session JSONL', async () => {
    const providerSessionId = 'provider-session-1';
    const cwd = '/Users/test/project';
    const filePath = writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        '{not-json}',
        { type: 'summary', summary: 'ignore me' },
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:00.000Z',
          message: { role: 'user', content: 'hello' },
        },
        {
          type: 'assistant',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:01.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'thinking...' },
              { type: 'text', text: 'hi' },
            ],
          },
        },
        {
          type: 'assistant',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:02.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { path: 'a.ts' } }],
          },
        },
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:03.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }],
          },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });

    expect(result).toMatchObject({ status: 'loaded', filePath });
    if (result.status !== 'loaded') {
      return;
    }

    expect(result.history).toEqual([
      {
        type: 'user',
        content: 'hello',
        timestamp: '2026-02-14T00:00:00.000Z',
      },
      {
        type: 'thinking',
        content: 'thinking...',
        timestamp: '2026-02-14T00:00:01.000Z',
      },
      {
        type: 'assistant',
        content: 'hi',
        timestamp: '2026-02-14T00:00:01.000Z',
      },
      {
        type: 'tool_use',
        content: 'Read',
        toolName: 'Read',
        toolId: 'tool-1',
        toolInput: { path: 'a.ts' },
        timestamp: '2026-02-14T00:00:02.000Z',
      },
      {
        type: 'tool_result',
        content: 'ok',
        toolId: 'tool-1',
        timestamp: '2026-02-14T00:00:03.000Z',
      },
    ]);
  });

  it('skips a signature-only thinking block with empty text (#3368)', async () => {
    const providerSessionId = 'provider-session-empty-thinking';
    const cwd = '/home/test/project';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'assistant',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:01.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: '', signature: 'sig' },
              { type: 'text', text: 'hi' },
            ],
          },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });

    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    expect(result.history).toEqual([
      {
        type: 'assistant',
        content: 'hi',
        timestamp: '2026-02-14T00:00:01.000Z',
      },
    ]);
  });

  it.each([
    { isMeta: true },
    { turnCompanion: true },
    { isMeta: true, turnCompanion: true },
    { isSidechain: true },
  ])('omits harness entries flagged with %j from the restored conversation', async (flags) => {
    const providerSessionId = 'harness-session';
    const cwd = '/Users/test/project';
    const timestamp = '2026-10-28T10:03:09.340Z';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp,
          message: { role: 'user', content: 'My prompt' },
        },
        ...['user', 'assistant'].map((role) => ({
          type: role,
          sessionId: providerSessionId,
          timestamp,
          ...flags,
          message: {
            role,
            content: '<local-command-caveat>Harness metadata</local-command-caveat>',
          },
        })),
        {
          type: 'assistant',
          sessionId: providerSessionId,
          timestamp,
          isMeta: false,
          turnCompanion: false,
          message: { role: 'assistant', content: 'My answer' },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    expect(result.history).toEqual([
      { type: 'user', content: 'My prompt', timestamp },
      { type: 'assistant', content: 'My answer', timestamp },
    ]);
    expect(buildTranscriptFromHistory(result.history)).toMatchObject([
      { source: 'user', text: 'My prompt' },
      { source: 'agent' },
    ]);
  });

  it.each(['string', 'blocks'])(
    'omits background task notifications with %s content from transcript reloads',
    async (format) => {
      const providerSessionId = 'background-task-session';
      const cwd = '/Users/test/project';
      const timestamp = '2026-11-02T01:19:21.463Z';
      const notification = [
        '<task-notification>',
        '<task-id>balvj0w5f</task-id>',
        '<tool-use-id>toolu-background</tool-use-id>',
        '<output-file>/private/tmp/tasks/balvj0w5f.output</output-file>',
        '<status>completed</status>',
        '<summary>Background command "Push warning commit" completed (exit code 0)</summary>',
        '</task-notification>',
      ].join('\n');
      const content = format === 'string' ? notification : [{ type: 'text', text: notification }];
      writeSessionFile({
        claudeConfigDir: tempDir,
        cwd,
        providerSessionId,
        entries: [
          {
            type: 'user',
            timestamp,
            message: { role: 'user', content: 'Push the commit' },
          },
          {
            type: 'user',
            timestamp,
            message: {
              role: 'user',
              content: [{ type: 'tool_result', tool_use_id: 'toolu-background', content: 'ok' }],
            },
          },
          {
            type: 'user',
            timestamp,
            isSidechain: false,
            origin: { kind: 'task-notification', producer: 'session-task', runId: 'run-1' },
            promptSource: 'system',
            message: { role: 'user', content },
          },
          {
            type: 'assistant',
            timestamp,
            message: { role: 'assistant', content: 'The commit was pushed.' },
          },
        ],
      });

      const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: cwd,
      });
      expect(result.status).toBe('loaded');
      if (result.status !== 'loaded') {
        return;
      }
      expect(result.history).toEqual([
        { type: 'user', content: 'Push the commit', timestamp },
        { type: 'tool_result', toolId: 'toolu-background', content: 'ok', timestamp },
        { type: 'assistant', content: 'The commit was pushed.', timestamp },
      ]);
      expect(buildTranscriptFromHistory(result.history)).toHaveLength(3);
    }
  );

  it.each([
    { origin: undefined, content: '<task-notification>pasted XML</task-notification>' },
    { origin: { kind: 'user' }, content: 'My prompt' },
    { origin: { kind: 'task-notification', subkind: 'routine' }, content: 'Run the routine' },
  ])('preserves genuine prompts with origin $origin', async ({ origin, content }) => {
    const providerSessionId = 'task-origin-prompt-session';
    const cwd = '/Users/test/project';
    const timestamp = '2026-11-02T01:19:21.463Z';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [{ type: 'user', timestamp, origin, message: { role: 'user', content } }],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result).toMatchObject({
      status: 'loaded',
      history: [{ type: 'user', content, timestamp }],
    });
  });

  it.each([{ isCompactSummary: true }, { isVisibleInTranscriptOnly: true }])(
    'omits the /compact summary user entry flagged with %j',
    async (flags) => {
      const providerSessionId = 'compacted-session';
      const cwd = '/Users/test/project';
      const timestamp = '2026-10-30T10:00:00.000Z';
      writeSessionFile({
        claudeConfigDir: tempDir,
        cwd,
        providerSessionId,
        entries: [
          {
            type: 'user',
            sessionId: providerSessionId,
            timestamp,
            message: { role: 'user', content: 'My prompt' },
          },
          {
            type: 'assistant',
            sessionId: providerSessionId,
            timestamp,
            message: { role: 'assistant', content: [{ type: 'text', text: 'My answer' }] },
          },
          {
            type: 'system',
            subtype: 'compact_boundary',
            sessionId: providerSessionId,
            timestamp,
            content: 'Conversation compacted',
          },
          {
            type: 'user',
            sessionId: providerSessionId,
            timestamp,
            ...flags,
            message: {
              role: 'user',
              content:
                'This session is being continued from a previous conversation that ran out of context. The conversation is summarized below: ...',
            },
          },
          {
            type: 'user',
            sessionId: providerSessionId,
            timestamp,
            message: { role: 'user', content: 'Next prompt' },
          },
        ],
      });

      const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: cwd,
      });
      expect(result.status).toBe('loaded');
      const history = result.status === 'loaded' ? result.history : [];
      expect(history.map(({ type, content }) => ({ type, content }))).toEqual([
        { type: 'user', content: 'My prompt' },
        { type: 'assistant', content: 'My answer' },
        { type: 'user', content: 'Next prompt' },
      ]);
    }
  );

  it('restores image attachments on the user message and omits image companion metadata', async () => {
    const providerSessionId = 'images-session';
    const cwd = '/Users/test/project';
    const timestamp = '2026-10-28T10:03:09.340Z';
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp,
          uuid: 'original-image',
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'Look at this screenshot' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
            ],
          },
        },
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp,
          isMeta: true,
          turnCompanion: true,
          message: {
            role: 'user',
            content: [
              {
                type: 'text',
                text: '[Image: source: /private/tmp/claude-501/project/images/1.png]',
              },
            ],
          },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    const transcript = buildTranscriptFromHistory(result.history);
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({
      source: 'user',
      text: 'Look at this screenshot',
      timestamp,
    });
    expect(transcript[0]?.attachments).toEqual([
      {
        id: expect.any(String),
        name: 'image-1.png',
        type: 'image/png',
        contentType: 'image',
        size: 68,
        data,
      },
    ]);
  });

  it('replays a combined human image and PR prompt without standalone separator bubbles', async () => {
    const providerSessionId = 'mixed-pr-image-session';
    const cwd = '/Users/test/project';
    const timestamp = '2026-10-28T10:03:09.340Z';
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const size = Buffer.byteLength(data, 'base64');
    const human: QueuedMessage = {
      id: 'human-image',
      text: 'Look at this screenshot',
      timestamp,
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
      attachments: [
        { id: 'image', name: 'image.png', type: 'image/png', contentType: 'image', size, data },
      ],
    };
    const pr: QueuedMessage = {
      id: 'pr-event-mixed',
      text: '<!-- factory-factory-pr-event:mixed -->\nPR failed',
      timestamp,
      settings: { ...human.settings },
      source: {
        type: 'pr_event',
        request: { workspaceId: 'workspace', prId: 'pr', bindingRevision: 1 },
      },
    };
    const messages = [human, pr];
    const content = combineBatchContents(
      messages,
      new Map(
        messages.map((message) => [
          message,
          processAttachmentsAndBuildContent(message.text, message.attachments),
        ])
      )
    );
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp,
          uuid: 'combined-image-pr',
          message: { role: 'user', content },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    const transcript = buildTranscriptFromHistory(result.history);
    expect(
      transcript.filter(
        (message) =>
          message.source === 'user' && !message.text?.trim() && !message.attachments?.length
      )
    ).toEqual([]);
    expect(transcript).toHaveLength(2);
    expect(transcript[0]).toMatchObject({
      source: 'user',
      text: human.text,
      attachments: [{ type: 'image/png', contentType: 'image', size, data }],
    });
    expect(transcript[1]).toMatchObject({
      source: 'agent',
      message: { type: 'pr_update', text: pr.text },
    });
  });

  it('restores image-only messages with multiple images and skips malformed image blocks', async () => {
    const providerSessionId = 'image-only-session';
    const cwd = '/Users/test/project';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          uuid: 'images-only',
          timestamp: '2026-10-28T10:03:09.340Z',
          message: {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/2Q==' },
              },
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/webp', data: 'UklGRg==' },
              },
              { type: 'image', source: { type: 'base64', media_type: 'text/html', data: 'YWJj' } },
              { type: 'image', source: { type: 'base64', media_type: 'image/png' } },
              { type: 'image', source: { type: 'url', url: 'https://example.com/image.png' } },
            ],
          },
        },
      ],
    });
    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    const transcript = buildTranscriptFromHistory(result.history);
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ source: 'user', text: '' });
    expect(transcript[0]?.attachments).toMatchObject([
      { name: 'image-1.jpeg', type: 'image/jpeg', size: 4, data: '/9j/2Q==' },
      { name: 'image-2.webp', type: 'image/webp', size: 4, data: 'UklGRg==' },
    ]);
    expect(new Set(transcript[0]?.attachments?.map((attachment) => attachment.id)).size).toBe(2);
    expect(
      await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: cwd,
      })
    ).toEqual(result);
  });

  it.each(['A', 'AAAA=', 'AAA===', 'AA=A', ''])(
    'skips invalid base64 image data %j without losing user text',
    async (data) => {
      const providerSessionId = 'invalid-base64-session';
      const cwd = '/Users/test/project';
      writeSessionFile({
        claudeConfigDir: tempDir,
        cwd,
        providerSessionId,
        entries: [
          {
            type: 'user',
            sessionId: providerSessionId,
            message: {
              role: 'user',
              content: [
                { type: 'text', text: 'Keep this prompt' },
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
              ],
            },
          },
        ],
      });
      const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
        providerSessionId,
        workingDir: cwd,
      });
      expect(result.status).toBe('loaded');
      if (result.status !== 'loaded') {
        return;
      }
      expect(result.history).toHaveLength(1);
      expect(result.history[0]).toMatchObject({ type: 'user', content: 'Keep this prompt' });
      expect(result.history[0]?.attachments).toBeUndefined();
    }
  );

  it.each([-1, 0, 1, 3])('applies the decoded image size limit at offset %i', async (offset) => {
    const providerSessionId = 'bounded-image-session';
    const cwd = '/Users/test/project';
    const size = MAX_IMAGE_SIZE + offset;
    const data = Buffer.alloc(size).toString('base64');
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'Keep this prompt' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
            ],
          },
        },
      ],
    });
    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });
    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    expect(result.history).toHaveLength(1);
    expect(result.history[0]).toMatchObject({ type: 'user', content: 'Keep this prompt' });
    expect(result.history[0]?.attachments?.map((attachment) => attachment.size) ?? []).toEqual(
      offset <= 0 ? [size] : []
    );
  });

  it('normalizes tool_result entries with omitted content to an empty string', async () => {
    const providerSessionId = 'provider-session-empty-tool-result';
    const cwd = '/Users/test/project';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp: '2026-02-14T00:00:00.000Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'tool-1' }],
          },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });

    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }

    expect(result.history).toEqual([
      {
        type: 'tool_result',
        content: '',
        toolId: 'tool-1',
        timestamp: '2026-02-14T00:00:00.000Z',
      },
    ]);
    expect(JSON.parse(JSON.stringify(result.history))).toEqual(result.history);
  });

  it('falls back to scanning all project directories when cwd differs', async () => {
    const providerSessionId = 'provider-session-2';
    const originalCwd = '/Users/test/original';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd: originalCwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          message: { role: 'user', content: 'hello from original cwd' },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: '/Users/test/different',
    });

    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }
    expect(result.history).toHaveLength(1);
    expect(result.history[0]).toMatchObject({
      type: 'user',
      content: 'hello from original cwd',
    });
  });

  it('returns not_found when session file does not exist', async () => {
    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId: 'missing-session',
      workingDir: '/Users/test/missing',
    });

    expect(result).toEqual({ status: 'not_found' });
  });

  it('uses non-epoch fallback timestamps when history entries have invalid timestamps', async () => {
    const providerSessionId = 'provider-session-invalid-ts';
    const cwd = '/Users/test/project';
    writeSessionFile({
      claudeConfigDir: tempDir,
      cwd,
      providerSessionId,
      entries: [
        {
          type: 'user',
          sessionId: providerSessionId,
          timestamp: 'not-a-date',
          message: { role: 'user', content: 'first' },
        },
        {
          type: 'assistant',
          sessionId: providerSessionId,
          createdAt: 'also-not-a-date',
          message: {
            role: 'assistant',
            timestamp: 'still-bad',
            content: 'second',
          },
        },
      ],
    });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });

    expect(result.status).toBe('loaded');
    if (result.status !== 'loaded') {
      return;
    }

    const firstTs = Date.parse(result.history[0]?.timestamp ?? '');
    const secondTs = Date.parse(result.history[1]?.timestamp ?? '');
    expect(firstTs).toBeGreaterThan(Date.parse('2000-01-01T00:00:00.000Z'));
    expect(secondTs).toBeGreaterThanOrEqual(firstTs);
  });

  it('returns error when the located session path cannot be read as a file', async () => {
    const providerSessionId = 'provider-session-dir';
    const cwd = '/Users/test/project-dir';
    const projectDir = join(tempDir, 'projects', encodeProjectPath(cwd));
    mkdirSync(projectDir, { recursive: true });
    const directoryPath = join(projectDir, `${providerSessionId}.jsonl`);
    mkdirSync(directoryPath, { recursive: true });

    const result = await claudeSessionHistoryLoaderService.loadSessionHistory({
      providerSessionId,
      workingDir: cwd,
    });

    expect(result).toEqual({
      status: 'error',
      reason: 'read_failed',
      filePath: directoryPath,
    });
  });
});
