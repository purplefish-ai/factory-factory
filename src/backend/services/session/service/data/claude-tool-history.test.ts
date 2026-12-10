import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { claudeSessionHistoryLoaderService } from './session-history-loader.service';

const providerSessionId = 'session-1';
const startedAt = '2026-12-10T00:40:33.579Z';
const completedAt = '2026-12-10T00:40:35.965Z';
const url = 'https://github.com/acme/example/pull/42';
const window = {
  from: new Date('2026-12-10T00:00:00.000Z'),
  to: new Date('2026-12-10T01:00:00.000Z'),
};
let configDir: string;
const workingDir = '/workspaces/fixture';
let project: string;

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'claude-tool-history-'));
  project = join(configDir, 'projects', '-workspaces-fixture');
  await mkdir(join(project, providerSessionId, 'subagents'), { recursive: true });
});

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

function call(id: string, source = providerSessionId) {
  return {
    type: 'assistant',
    sessionId: source,
    timestamp: startedAt,
    cwd: workingDir,
    message: {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id,
          name: 'Bash',
          input: { command: 'gh pr create --base main --head fixture --title Fixture' },
        },
      ],
    },
  };
}

function result(id: string, content = url, timestamp = completedAt) {
  return {
    type: 'user',
    sessionId: providerSessionId,
    timestamp,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }],
    },
  };
}

function writeRows(path: string, rows: unknown[]) {
  return writeFile(path, rows.map((row) => JSON.stringify(row)).join('\n'));
}

function read({ maxBytes = 10_000, maxFiles = 32, cwd = workingDir, tool = 'Bash' } = {}) {
  return claudeSessionHistoryLoaderService.readToolHistory({
    providerSessionId,
    workingDir: cwd,
    configDir,
    ...window,
    budget: { bytes: maxBytes, files: maxFiles },
    includeTool: (name) => name === tool,
    signal: new AbortController().signal,
  });
}

it('pairs tool IDs within the same parent or native child transcript', async () => {
  await writeRows(join(project, `${providerSessionId}.jsonl`), [
    call('parent'),
    call('wrong-session', 'other-session'),
    result('wrong-session'),
    result('child'),
    result('parent'),
    {
      type: 'pr-link',
      sessionId: providerSessionId,
      timestamp: completedAt,
      prUrl: url,
    },
  ]);
  await writeRows(join(project, providerSessionId, 'subagents', 'agent-test.jsonl'), [
    call('child'),
    result('child', `created ${url}`),
    result('parent', 'wrong transcript'),
  ]);

  const history = await read();
  expect(history.complete).toBe(true);
  expect(history.transcripts).toMatchObject([
    {
      subagentId: null,
      tools: [
        {
          id: 'parent',
          content: url,
          startedAt: new Date(startedAt),
          completedAt: new Date(completedAt),
        },
      ],
      references: [{ url, at: new Date(completedAt) }],
    },
    {
      subagentId: 'agent-test',
      tools: [{ id: 'child', content: `created ${url}` }],
      references: [],
    },
  ]);
});

it('finds the provider transcript for a Windows worktree spelling', async () => {
  const cwd = 'C:\\workspaces\\fixture';
  const windowsProject = join(configDir, 'projects', 'C-workspaces-fixture');
  await mkdir(windowsProject);
  await writeRows(join(windowsProject, `${providerSessionId}.jsonl`), [
    { ...call('windows'), cwd },
    result('windows'),
  ]);

  await expect(read({ cwd })).resolves.toMatchObject({
    complete: true,
    transcripts: [{ tools: [{ id: 'windows', workingDir: cwd }] }],
  });
});

it.each(['assistant', 'user'] as const)(
  'pairs a qualified MCP tool with its saved %s result',
  async (role) => {
    const id = 'mcptoolu_fixture';
    const content = JSON.stringify({ html_url: url, number: 42 });
    await writeRows(join(project, `${providerSessionId}.jsonl`), [
      {
        ...call(id),
        message: {
          role: 'assistant',
          content: [
            {
              type: 'mcp_tool_use',
              id,
              name: 'create_pull_request',
              server_name: 'github',
              input: { owner: 'acme', repo: 'example', base: 'main', head: 'fixture' },
            },
          ],
        },
      },
      {
        ...result(id),
        type: role,
        message: {
          role,
          content: [
            {
              type: 'mcp_tool_result',
              tool_use_id: id,
              is_error: false,
              content: [{ type: 'text', text: content }],
            },
          ],
        },
      },
    ]);

    await expect(read({ tool: 'mcp__github__create_pull_request' })).resolves.toMatchObject({
      complete: true,
      transcripts: [{ tools: [{ id, name: 'mcp__github__create_pull_request', content }] }],
    });
  }
);

it('omits duplicate tool calls and results outside the chosen time range', async () => {
  await writeRows(join(project, `${providerSessionId}.jsonl`), [
    call('duplicate'),
    call('duplicate'),
    result('duplicate'),
    call('outside'),
    result('outside', url, '2026-12-10T02:00:00.000Z'),
  ]);

  await expect(read()).resolves.toMatchObject({
    complete: true,
    transcripts: [{ tools: [] }],
  });
});

it('bounds file and byte reads and skips symlinked child files', async () => {
  const parent = join(project, `${providerSessionId}.jsonl`);
  const child = join(project, providerSessionId, 'subagents', 'agent-test.jsonl');
  await writeRows(parent, [call('parent'), result('parent')]);
  await symlink(parent, child);
  await expect(read()).resolves.toMatchObject({
    complete: false,
    transcripts: [{ subagentId: null }],
  });

  await rm(child);
  await writeRows(child, [call('child'), result('child')]);
  await expect(read({ maxFiles: 1 })).resolves.toMatchObject({
    complete: false,
    transcripts: [{ subagentId: null }],
  });
  await expect(read({ maxBytes: 1 })).resolves.toEqual({ complete: false, transcripts: [] });
});

it('excludes results from an incomplete file while preserving complete sibling files', async () => {
  await writeRows(join(project, `${providerSessionId}.jsonl`), [
    call('parent'),
    result('parent'),
    ...Array.from({ length: 2000 }, (_, number) => ({
      type: 'pr-link',
      sessionId: providerSessionId,
      timestamp: completedAt,
      prUrl: `https://github.com/acme/example/pull/${number + 1}`,
    })),
    result('parent', 'conflicting result after the proof budget'),
  ]);
  await writeRows(join(project, providerSessionId, 'subagents', 'agent-test.jsonl'), [
    call('child'),
    result('child'),
  ]);

  await expect(read({ maxBytes: 512 * 1024 })).resolves.toMatchObject({
    complete: false,
    transcripts: [
      { subagentId: null, tools: [] },
      { subagentId: 'agent-test', tools: [{ id: 'child' }] },
    ],
  });
});
