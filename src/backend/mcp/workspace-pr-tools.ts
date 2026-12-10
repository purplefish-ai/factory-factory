import { z } from 'zod';
import {
  linkPullRequestInputSchema,
  linkPullRequestResultSchema,
  listLinkedPullRequestsInputSchema,
  listLinkedPullRequestsResultSchema,
} from '@/shared/workspace-pr-tools';
import { callTrpcMutation, callTrpcQuery } from './trpc-transport';

const tools = [
  {
    name: 'link_pull_request',
    description:
      'Register a GitHub pull request with this workspace. After creating a PR, pass the exact URL returned by GitHub, including for another branch or repository. A pending sync means the link is stored and PR details will refresh separately.',
    path: 'workspacePrTools.link',
    input: linkPullRequestInputSchema,
    output: linkPullRequestResultSchema,
    request: callTrpcMutation,
  },
  {
    name: 'list_linked_pull_requests',
    description:
      'List active pull requests linked to this workspace with their last known state. Pass nextCursor as cursor to read the next page.',
    path: 'workspacePrTools.list',
    input: listLinkedPullRequestsInputSchema,
    output: listLinkedPullRequestsResultSchema,
    request: callTrpcQuery,
  },
];

const definitions = tools.map(({ name, description, input }) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { io: 'input' }),
}));

export function listWorkspacePrTools(token: string | undefined) {
  return token ? definitions : [];
}

function toolError(structuredContent: { outcome: string }, message: string) {
  return { isError: true, structuredContent, content: [{ type: 'text' as const, text: message }] };
}

export async function callWorkspacePrTool(
  name: string,
  args: unknown,
  apiBase: string,
  token: string | undefined
) {
  const tool = tools.find((definition) => definition.name === name);
  if (!tool) {
    return null;
  }
  const unavailable = 'Pull request tools are unavailable for this session.';
  if (!token) {
    return toolError({ outcome: 'grant_unavailable' }, unavailable);
  }
  const input = tool.input.safeParse(args);
  if (!input.success) {
    return toolError(
      { outcome: 'invalid_input' },
      `Invalid pull request tool input. ${input.error.issues[0]?.message ?? ''}`.trim()
    );
  }
  const { result, error, errorCode } = await tool.request(apiBase, tool.path, input.data, {
    bearerToken: token,
  });
  if (errorCode === 'UNAUTHORIZED' || errorCode === 'FORBIDDEN') {
    return toolError({ outcome: 'grant_unavailable' }, unavailable);
  }
  const output = tool.output.safeParse(result);
  if (error !== undefined || !output.success) {
    return toolError(
      { outcome: 'request_failed' },
      'Factory Factory could not confirm the pull request operation. Retry the tool to check the result.'
    );
  }
  const data = output.data;
  if ('outcome' in data) {
    if (data.outcome === 'detached') {
      return toolError(
        data,
        'This pull request was detached. Restore it from the workspace PR menu to link it again.'
      );
    }
    if (data.outcome === 'workspace_unavailable') {
      return toolError(data, 'The current workspace is unavailable for linking a pull request.');
    }
  }
  return {
    structuredContent: data,
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}
