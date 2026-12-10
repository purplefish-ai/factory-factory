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
  nextCursor: z.string().min(1).nullable(),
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
    if (linked.url !== url) {
      throw new Error('Workspace MCP returned a different pull request URL.');
    }

    const seenCursors = new Set();
    let cursor = null;
    do {
      const list = toolReply.parse(
        await call('list_linked_pull_requests', cursor ? { cursor } : {})
      );
      if (list.isError) {
        throw new Error(list.content.map(({ text }) => text).join(' '));
      }
      const page = listSchema.parse(list.structuredContent);
      if (page.items.some((pr) => pr.prId === linked.prId && pr.url === url)) {
        return `Registered and verified pull request #${number}.`;
      }
      cursor = page.nextCursor;
      if (cursor && seenCursors.has(cursor)) {
        throw new Error('Workspace MCP repeated a pull request list cursor.');
      }
      seenCursors.add(cursor);
    } while (cursor);

    throw new Error('The linked pull request was missing from the workspace list.');
  });
}
