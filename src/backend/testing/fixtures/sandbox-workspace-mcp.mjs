// Drives the workspace MCP process configured by a pinned provider adapter in the sandbox.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const serverName = 'factory-factory-child-workspace';

const configSchema = z.object({
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
const claudeServersSchema = z.record(z.string(), z.unknown());
const responseSchema = z.object({
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});
const listSchema = z.object({ tools: z.array(z.object({ name: z.string() })) });

export function claudeWorkspaceMcpConfig(mcpServers) {
  return claudeServersSchema.parse(mcpServers ?? {})[serverName];
}

export async function withWorkspaceMcp(rawConfig, run) {
  const { command, args, env } = configSchema.parse(rawConfig);
  const api = new URL(env.FF_API_BASE_URL ?? '');
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(api.hostname) ||
    !args.some((arg) => /[/\\]workspace-mcp-server\.[jt]s$/.test(arg))
  ) {
    throw new Error('The sandbox MCP fixture requires the local workspace MCP server.');
  }

  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  const output = lines[Symbol.asyncIterator]();
  let failure;
  const stopReading = (error) => {
    failure = error;
    lines.close();
  };
  child.on('error', stopReading);
  child.stdin.on('error', stopReading);
  const deadline = setTimeout(() => {
    stopReading(new Error('The sandbox workspace MCP session exceeded its 20-second budget.'));
    child.kill();
  }, 20_000);
  let nextId = 0;

  async function request(method, params = {}) {
    const id = ++nextId;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (;;) {
      const line = await output.next();
      if (line.done) {
        throw failure ?? new Error(`Sandbox workspace MCP closed during ${method}.`);
      }
      const reply = responseSchema.parse(JSON.parse(line.value));
      if (reply.id === id) {
        if (reply.error) {
          throw new Error(reply.error.message);
        }
        return reply.result;
      }
    }
  }

  try {
    await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'factory-factory-sandbox', version: '1.0.0' },
    });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = listSchema.parse(await request('tools/list'));
    return await run({
      tools: tools.map(({ name }) => name),
      call: (name, args) => request('tools/call', { name, arguments: args }),
    });
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
