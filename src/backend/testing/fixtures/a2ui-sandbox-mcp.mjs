// Publishes the fixture widget through the Workspace MCP process in the opted-in scenario.
import { z } from 'zod';
import { claudeWorkspaceMcpConfig, withWorkspaceMcp } from './sandbox-workspace-mcp.mjs';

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

const resultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
});

export function publishClaudeSandboxWidget(mcpServers, kind) {
  return publishSandboxWidget(claudeWorkspaceMcpConfig(mcpServers), kind);
}

export function publishSandboxWidget(rawConfig, kind) {
  return withWorkspaceMcp(rawConfig, async ({ tools, call }) => {
    if (!tools.includes('publish_widget')) {
      throw new Error('Workspace MCP did not advertise publish_widget.');
    }
    const publish = async (args) => resultSchema.parse(await call('publish_widget', args));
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
  });
}
