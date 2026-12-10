import { z } from 'zod';
import { claudeWorkspaceMcpConfig, withWorkspaceMcp } from './sandbox-workspace-mcp.mjs';

const toolReply = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  structuredContent: z.unknown(),
});
const linkSchema = z.object({
  outcome: z.enum(['attached', 'already_linked']),
  prId: z.string().min(1),
  url: z.url(),
  syncStatus: z.enum(['synced', 'pending']),
});
const listSchema = z.object({
  items: z.array(z.object({ prId: z.string().min(1), url: z.url() })),
});

export function linkClaudeSandboxWorkspacePr(mcpServers, number) {
  return linkSandboxWorkspacePr(claudeWorkspaceMcpConfig(mcpServers), number);
}

export function linkSandboxWorkspacePr(rawConfig, number) {
  if (!number || !/^[1-9]\d*$/.test(number)) {
    throw new Error('The Workspace PR fixture needs a positive pull request number.');
  }
  const url = `https://github.com/sandbox-fixture/another-repository/pull/${number}`;
  return withWorkspaceMcp(rawConfig, async ({ tools, call }) => {
    if (!tools.includes('link_pull_request') || !tools.includes('list_linked_pull_requests')) {
      throw new Error('Workspace MCP did not advertise both pull request tools.');
    }
    const link = toolReply.parse(await call('link_pull_request', { url }));
    if (link.isError) {
      throw new Error(link.content.map(({ text }) => text).join(' '));
    }
    const linked = linkSchema.parse(link.structuredContent);
    const list = toolReply.parse(await call('list_linked_pull_requests', {}));
    if (list.isError) {
      throw new Error(list.content.map(({ text }) => text).join(' '));
    }
    const { items } = listSchema.parse(list.structuredContent);
    if (linked.url !== url || !items.some((pr) => pr.prId === linked.prId && pr.url === url)) {
      throw new Error('The linked pull request was missing from the workspace list.');
    }
    return `Registered and verified pull request #${number}.`;
  });
}
