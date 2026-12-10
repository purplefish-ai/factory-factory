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

/**
 * Run a fixture against one MCP process. Await each call before starting the next.
 * @template Result
 * @param {unknown} rawConfig
 * @param {(client: { tools: string[], call: (name: string, args: Record<string, unknown>) => Promise<unknown> }) => Promise<Result>} run
 */
export async function withWorkspaceMcp(rawConfig, run) {
  const { command, args, env } = configSchema.parse(rawConfig);
  const api = URL.parse(env.FF_API_BASE_URL ?? '');
  if (
    !api ||
    !['http:', 'https:'].includes(api.protocol) ||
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
  let requestInFlight = false;

  async function request(method, params = {}) {
    if (requestInFlight) {
      throw new Error('Sandbox workspace MCP calls must be sequential.');
    }
    requestInFlight = true;
    try {
      const id = ++nextId;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      const line = await output.next();
      if (line.done) {
        throw failure ?? new Error(`Sandbox workspace MCP closed during ${method}.`);
      }
      const reply = responseSchema.parse(JSON.parse(line.value));
      if (reply.id !== id) {
        throw new Error(`Unexpected sandbox workspace MCP response ID during ${method}.`);
      }
      if (reply.error) {
        throw new Error(reply.error.message);
      }
      return reply.result;
    } finally {
      requestInFlight = false;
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
