import { expect, it } from 'vitest';
import { withWorkspaceMcp } from './sandbox-workspace-mcp.mjs';
import { linkSandboxWorkspacePr } from './workspace-pr-sandbox-mcp.mjs';

const stubServer = [
  "const { createInterface } = require('node:readline');",
  "const prUrl = 'https://github.com/sandbox-fixture/another-repository/pull/42';",
  "const pr = { prId: 'linked-pr', url: prUrl };",
  'const input = createInterface({ input: process.stdin });',
  "input.on('line', (line) => {",
  '  const { id, method, params } = JSON.parse(line);',
  '  if (id === undefined) return;',
  '  let result;',
  "  if (method === 'initialize') result = {};",
  "  if (method === 'tools/list') result = { tools: [{ name: 'link_pull_request' }, { name: 'list_linked_pull_requests' }] };",
  "  if (method === 'tools/call') {",
  "    if (params.name === 'ping') result = 'pong';",
  "    if (params.name === 'link_pull_request') {",
  "      if (params.arguments.url !== prUrl) throw new Error('Unexpected registered PR URL');",
  "      result = { content: [], structuredContent: { ...pr, outcome: 'attached', syncStatus: 'pending' } };",
  '    }',
  "    if (params.name === 'list_linked_pull_requests') {",
  '      const cursor = params.arguments.cursor;',
  "      const page = cursor === 'first-page' ? { items: [pr], nextCursor: null } : { items: [], nextCursor: 'first-page' };",
  '      result = { content: [], structuredContent: page };',
  '    }',
  '  }',
  "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');",
  '});',
].join('\n');

function config(env: Record<string, string> = { FF_API_BASE_URL: 'http://127.0.0.1:3001' }) {
  return {
    command: process.execPath,
    args: ['--eval', stubServer, './workspace-mcp-server.ts'],
    env,
  };
}

it.each([undefined, 'not a URL'])(
  'reports an invalid or missing loopback API base without starting the MCP process',
  async (baseUrl) => {
    const env: Record<string, string> = baseUrl ? { FF_API_BASE_URL: baseUrl } : {};
    const run = () => {
      throw new Error('The fixture should reject this launch configuration');
    };
    await expect(withWorkspaceMcp(config(env), run)).rejects.toThrow(
      'The sandbox MCP fixture requires the local workspace MCP server.'
    );
  }
);

it('rejects overlapping calls without interrupting the active request', async () => {
  await withWorkspaceMcp(config(), async ({ call }) => {
    const active = call('ping', {});
    await expect(call('ping', {})).rejects.toThrow(
      'Sandbox workspace MCP calls must be sequential.'
    );
    await expect(active).resolves.toBe('pong');
  });
});

it('verifies a newly linked pull request on a later page', async () => {
  await expect(linkSandboxWorkspacePr(config(), '42')).resolves.toBe(
    'Registered and verified pull request #42.'
  );
});
