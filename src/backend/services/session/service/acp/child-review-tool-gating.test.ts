import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { getChildWorkspaceMcpServerConfig } from './child-workspace-mcp-server';

const RUN_TOOL = 'run_child_adversarial_reviews';

async function listToolsAndCall(parentWorkspaceId: string | null, workflow: string | undefined) {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/trpc/userSettings.get')) {
      res.end(JSON.stringify({ result: { data: { json: { childWorkspacesEnabled: true } } } }));
      return;
    }
    if (req.url?.startsWith('/api/trpc/adversarialReview.triggerForChildren')) {
      res.end(JSON.stringify({ result: { data: { json: { rows: [] } } } }));
      return;
    }
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Missing fixture port');
    }
    const config = getChildWorkspaceMcpServerConfig({
      nodeExecPath: process.execPath,
      workspaceId: 'ws',
      parentWorkspaceId,
      workflow,
      apiBaseUrl: `http://127.0.0.1:${address.port}`,
    });
    const child = spawn(config.command, config.args, {
      cwd: tmpdir(),
      env: { ...process.env, ...config.env },
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stdin.end(
      `${[
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: RUN_TOOL, arguments: {} } },
      ]
        .map((message) => JSON.stringify(message))
        .join('\n')}\n`
    );
    await once(child, 'close');
    const rows = stdout
      .trim()
      .split('\n')
      .map((line) =>
        z
          .object({
            id: z.number(),
            result: z
              .object({
                tools: z.array(z.object({ name: z.string() })).optional(),
                isError: z.boolean().optional(),
              })
              .optional(),
            error: z.object({ code: z.number() }).optional(),
          })
          .parse(JSON.parse(line))
      );
    return {
      tools: rows.find((row) => row.id === 1)?.result?.tools?.map((tool) => tool.name) ?? [],
      callError: rows.find((row) => row.id === 2)?.error?.code,
      callIsError: rows.find((row) => row.id === 2)?.result?.isError === true,
    };
  } finally {
    server.close();
  }
}

// 30 s: each case starts its own Node + tsx MCP server.
it.each([
  { label: 'a chat', parent: null, workflow: 'followup', offered: true },
  ...[
    'ratchet',
    'ci-fix',
    'pr-monitoring',
    'periodic-task',
    'event-agent',
    'adversarial_review',
    '',
  ].map((workflow) => ({
    label: `workflow "${workflow}"`,
    parent: null,
    workflow,
    offered: false,
  })),
  { label: 'an unknown workflow', parent: null, workflow: undefined, offered: false },
  { label: 'a child workspace chat', parent: 'parent-ws', workflow: 'followup', offered: false },
])(
  'offers the batch review and child wake tools only to parent chats ($label)',
  async ({ parent, workflow, offered }) => {
    const { tools, callError, callIsError } = await listToolsAndCall(parent, workflow);
    expect(tools.includes(RUN_TOOL)).toBe(offered);
    expect(tools.includes('wake_child_workspaces')).toBe(offered);
    expect(tools.includes('list_child_workspaces')).toBe(parent === null);
    if (offered) {
      expect(callError).toBeUndefined();
      expect(callIsError).toBe(false);
    } else {
      expect(callError).toBe(-32_601);
    }
  },
  30_000
);
