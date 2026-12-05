// Drives the workspace MCP process configured by the pinned provider adapter. The scripted
// providers call this from their opted-in widget scenario, in place of model inference.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const serverName = 'factory-factory-child-workspace';
const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const publication = {
  publicationId: 'chat-test-run-widget',
  fallback: 'Chat test run: 42 passed, 2 failed in 18 seconds.',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'chat-test-run',
      catalogId,
      // Uses every basic component and Text variant, so the sandbox shows the whole catalog.
      components: [
        { id: 'root', component: 'Card', child: 'content' },
        { id: 'content', component: 'Column', children: ['title', 'summary', 'suites'] },
        { id: 'title', component: 'Text', text: 'Chat test run' },
        { id: 'summary', component: 'Text', text: { '@path': '/summary' } },
        { id: 'suites', component: 'Row', children: ['replay', 'queue', 'catalog'] },
        {
          id: 'replay',
          component: 'Text',
          variant: 'caption',
          text: 'Transcript replay: 1 failed',
        },
        { id: 'queue', component: 'Text', variant: 'caption', text: 'Queue recovery: 1 failed' },
        { id: 'catalog', component: 'Text', variant: 'caption', text: { '@path': '/catalog' } },
      ],
      dataModel: {
        summary: '42 passed · 2 failed · 18 seconds',
        catalog: 'Widget catalog: <b>16 passed</b>',
      },
    },
  },
};

const reviewPublication = {
  publicationId: 'chat-test-run-review',
  fallback: 'Chat test results: 42 passed, 2 failed in 18 seconds.',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'chat-test-review',
      catalogId: 'urn:factory-factory:widgets:test-run-review:v1',
      components: [
        {
          id: 'root',
          component: 'TestRunReview',
          title: 'Chat test results',
          command: 'pnpm test',
          durationMs: 18_000,
          suites: [
            {
              id: 'replay',
              name: 'Transcript replay',
              passed: 18,
              failed: 1,
              durationMs: 8200,
              failure: {
                test: 'restores a streamed message after reconnect',
                detail: 'Expected one assistant row after replay.',
              },
            },
            {
              id: 'queue',
              name: 'Queue recovery',
              passed: 8,
              failed: 1,
              durationMs: 6700,
              failure: {
                test: 'preserves FIFO order when restoring a queued turn',
                detail: 'The recovered queue returned the newer prompt first.',
              },
            },
            {
              id: 'catalog',
              name: 'Widget catalog',
              passed: 16,
              failed: 0,
              durationMs: 3100,
            },
          ],
        },
      ],
    },
  },
};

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
const resultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
});

/** `mcpServers` is the server map the fake Claude CLI was given, keyed by server name. */
export function publishClaudeSandboxWidget(mcpServers, kind) {
  return publishSandboxWidget(claudeServersSchema.parse(mcpServers ?? {})[serverName], kind);
}

export async function publishSandboxWidget(rawConfig, kind) {
  const { command, args, env } = configSchema.parse(rawConfig);
  const api = new URL(env.FF_API_BASE_URL ?? '');
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(api.hostname) ||
    !args.some((arg) => /[/\\]workspace-mcp-server\.[jt]s$/.test(arg))
  ) {
    throw new Error('Sandbox widget publication requires the local workspace MCP server.');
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

  async function publish(args) {
    return resultSchema.parse(
      await request('tools/call', { name: 'publish_widget', arguments: args })
    );
  }

  try {
    await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'factory-factory-sandbox', version: '1.0.0' },
    });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = listSchema.parse(await request('tools/list'));
    if (!tools.some(({ name }) => name === 'publish_widget')) {
      throw new Error('Workspace MCP did not advertise publish_widget.');
    }
    const invalid = {
      ...publication,
      surface: {
        ...publication.surface,
        createSurface: {
          ...publication.surface.createSurface,
          components: [{ id: 'root', component: 'Card', child: 'missing' }],
        },
      },
    };
    const rejected = await publish(invalid);
    if (!rejected.isError || !rejected.content.some(({ text }) => text.trim() !== '')) {
      throw new Error('Workspace MCP did not return a repairable invalid-widget error.');
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await publish(kind === 'review' ? reviewPublication : publication);
      if (result.isError) {
        throw new Error(result.content.map(({ text }) => text).join(' '));
      }
    }
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
