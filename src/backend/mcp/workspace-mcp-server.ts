/**
 * Workspace MCP server.
 *
 * Exposes tools over stdio MCP (JSON-RPC 2.0):
 * The runtime passes workspace context as a JSON command-line argument.
 * This entry point validates it before starting the stdio MCP loop.
 *
 * The session runtime injects the spawn configuration; application tool
 * implementations live here, outside ACP internals.
 */

import { createInterface } from 'node:readline';
import { z } from 'zod';
import { chiefOfStaffMcpGrantEnv } from '@/backend/lib/chief-of-staff-mcp-grant';
import { widgetMcpGrantEnv } from '@/backend/lib/widget-mcp-grant';
import { workspacePrMcpGrantEnv } from '@/backend/lib/workspace-pr-mcp-grant';
import { configService } from '@/backend/services/config.service';
import { isInteractiveChatWorkflow } from '@/shared/adversarial-review';
import { slackThreadMcpGrantEnv, slackThreadMcpReplyEnv } from '@/shared/slack-thread';
import { workspaceMailSendMetadataSchema } from '@/shared/workspace-mail';
import {
  AUTOMATION_AUTHORING_TOOLS,
  callAutomationAuthoringTool,
} from './automation-authoring-tools';
import { callChiefOfStaffTool, listChiefOfStaffTools } from './chief-of-staff-tools';
import {
  formatChildList,
  formatReviewBatch,
  LIST_CHILD_WORKSPACES_DESCRIPTION,
  RUN_CHILD_REVIEWS_DESCRIPTION,
} from './child-review-tools';
import { formatWakeResults, WAKE_CHILD_WORKSPACES_DESCRIPTION } from './child-wake-tools';
import { callLinearIssueTool, LINEAR_ISSUE_TOOL } from './linear-issue-tool';
import {
  callSlackThreadTool,
  listSlackThreadTools,
  type SlackThreadToolAccess,
} from './slack-thread-tools';
import { describeSpawnedChild } from './spawn-child-result';
import { callTrpcMutation, callTrpcQuery } from './trpc-transport';
import { callWidgetTool, listWidgetTools } from './widget-tools';
import { callWorkspaceMailTool, WORKSPACE_MAIL_TOOLS } from './workspace-mail-tools';
import { callWorkspacePrTool, listWorkspacePrTools } from './workspace-pr-tools';

// ---------------------------------------------------------------------------
// Types (minimal MCP protocol subset)
// ---------------------------------------------------------------------------

const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.unknown().optional(),
});
type JsonRpcRequest = z.infer<typeof requestSchema>;
const toolCallSchema = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
type JsonRpcResponse = {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
};

type WorkspaceToolContext = {
  workspaceId: string;
  args: Record<string, unknown>;
  apiBase: string;
};

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const SPAWN_TOOL = {
  name: 'spawn_child_workspace',
  hasParent: false,
  handle: handleSpawnTool,
  description:
    'Create a child workspace to handle a sub-task, optionally in a different project. ' +
    'Requires user confirmation — use for substantial, longer-running work only.',
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: 'ID of the project to create the workspace in' },
      name: { type: 'string', description: 'Name for the child workspace' },
      description: { type: 'string', description: 'Optional description' },
      initialPrompt: { type: 'string', description: 'Starting prompt for the child session' },
      reportBackOn: {
        type: 'string',
        description: 'Describe when the child should report back (e.g. "when a PR is opened")',
      },
    },
    required: ['projectId', 'name'],
  },
};

const mailMetadataProperties = z.toJSONSchema(workspaceMailSendMetadataSchema).properties;

const SEND_MSG_TOOL = {
  name: 'send_message_to_parent',
  hasParent: true,
  handle: handleSendMsgTool,
  description:
    'Persist mail in the parent workspace inbox. Use PROGRESS with a taskKey for quiet replaceable updates; use BLOCKER, QUESTION, COMPLETION or INSTRUCTION for actionable mail. Keep reports in artifacts and include pointers.',
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Mail body (plain text or markdown)' },
      ...mailMetadataProperties,
    },
    required: ['message'],
  },
};

const SEND_MSG_TO_CHILD_TOOL = {
  name: 'send_message_to_child',
  hasParent: false,
  handle: handleSendMsgToChildTool,
  description:
    'Persist mail in a child workspace inbox. Use INSTRUCTION for new direction, QUESTION for a decision, and PROGRESS with a taskKey for quiet replaceable status. Mail is retrieved explicitly by the recipient.',
  inputSchema: {
    type: 'object',
    properties: {
      childWorkspaceId: { type: 'string', description: 'ID of the child workspace' },
      message: { type: 'string', description: 'Mail body' },
      ...mailMetadataProperties,
    },
    required: ['childWorkspaceId', 'message'],
  },
};

const ARCHIVE_CHILD_TOOL = {
  name: 'archive_child_workspace',
  hasParent: false,
  handle: handleArchiveChildTool,
  description:
    'Archive a child workspace when it has completed its task (e.g. PR is merged). This stops the child workspace and cleans up its resources.',
  inputSchema: {
    type: 'object',
    properties: {
      childWorkspaceId: { type: 'string', description: 'ID of the child workspace to archive' },
      removeGitIndexLock: {
        type: 'boolean',
        description:
          'Remove the child worktree Git index lock before retrying archive. Set true only after explicit user confirmation in response to a Git lock error.',
      },
    },
    required: ['childWorkspaceId'],
  },
};

const LIST_PROJECTS_TOOL = {
  name: 'list_projects',
  hasParent: false,
  handle: handleListProjectsTool,
  description:
    'List all available projects. Use this to discover project IDs before calling spawn_child_workspace.',
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
  },
};

const LIST_CHILDREN_TOOL = {
  name: 'list_child_workspaces',
  hasParent: false,
  handle: handleListChildrenTool,
  description: LIST_CHILD_WORKSPACES_DESCRIPTION,
  inputSchema: { type: 'object', properties: {}, required: [] },
};

const RUN_CHILD_REVIEWS_TOOL = {
  name: 'run_child_adversarial_reviews',
  hasParent: false,
  /** Offered only in sessions where a person is chatting; see isInteractiveChatWorkflow. */
  interactiveOnly: true,
  handle: handleRunChildReviewsTool,
  description: RUN_CHILD_REVIEWS_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      childWorkspaceIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional subset of child workspace IDs. Defaults to all children.',
      },
      prIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional PR ids (prId from list_child_workspaces) to review only those PRs.',
      },
    },
    required: [],
  },
};

const WAKE_CHILDREN_TOOL = {
  name: 'wake_child_workspaces',
  hasParent: false,
  /** Offered only in sessions where a person is chatting; see isInteractiveChatWorkflow. */
  interactiveOnly: true,
  handle: handleWakeChildrenTool,
  description: WAKE_CHILD_WORKSPACES_DESCRIPTION,
  inputSchema: {
    type: 'object',
    properties: {
      childWorkspaceIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional subset of child workspace IDs. Defaults to every active child.',
      },
    },
    required: [],
  },
};

const childWorkspaceTools: Array<{
  name: string;
  hasParent: boolean;
  interactiveOnly?: boolean;
  handle: (req: JsonRpcRequest, context: WorkspaceToolContext) => Promise<void>;
  description: string;
  inputSchema: object;
}> = [
  LIST_PROJECTS_TOOL,
  LIST_CHILDREN_TOOL,
  RUN_CHILD_REVIEWS_TOOL,
  WAKE_CHILDREN_TOOL,
  SPAWN_TOOL,
  SEND_MSG_TO_CHILD_TOOL,
  ARCHIVE_CHILD_TOOL,
  SEND_MSG_TOOL,
];

// ---------------------------------------------------------------------------
// MCP server main loop
// ---------------------------------------------------------------------------

function send(msg: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleSpawnTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const { result, error } = await callTrpcMutation(apiBase, 'workspace.createChild', {
    parentWorkspaceId: workspaceId,
    projectId: args.projectId,
    name: args.name,
    description: args.description,
    initialPrompt: args.initialPrompt,
    reportBackOn: args.reportBackOn,
  });
  if (error) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: `Error: ${error}` }], isError: true },
    });
  } else {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: describeSpawnedChild(result) }] },
    });
  }
}

function sendMailError(req: JsonRpcRequest, error: string): void {
  send({
    jsonrpc: '2.0',
    id: req.id,
    result: { content: [{ type: 'text', text: `Error: ${error}` }], isError: true },
  });
}

function parseMailSendMetadata(req: JsonRpcRequest, args: Record<string, unknown>) {
  const metadata = workspaceMailSendMetadataSchema.safeParse(args);
  if (metadata.success) {
    return metadata.data;
  }
  const issue = metadata.error.issues[0];
  sendMailError(
    req,
    `Invalid mail metadata: ${issue?.path.join('.') || 'metadata'}: ${issue?.message ?? 'Invalid value'}`
  );
  return undefined;
}

async function handleSendMsgTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const metadata = parseMailSendMetadata(req, args);
  if (!metadata) {
    return;
  }
  const { result, error } = await callTrpcMutation(apiBase, 'workspace.sendMessageToParent', {
    childWorkspaceId: workspaceId,
    message: args.message,
    ...metadata,
  });
  const mailError =
    error ||
    (z.object({ persisted: z.literal(true) }).safeParse(result).success
      ? undefined
      : 'Mail was not persisted.');
  if (mailError) {
    sendMailError(req, mailError);
  } else {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: 'Mail persisted in parent workspace inbox.' }] },
    });
  }
}

async function handleSendMsgToChildTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const metadata = parseMailSendMetadata(req, args);
  if (!metadata) {
    return;
  }
  const { result, error } = await callTrpcMutation(apiBase, 'workspace.sendMessageToChild', {
    parentWorkspaceId: workspaceId,
    childWorkspaceId: args.childWorkspaceId,
    message: args.message,
    ...metadata,
  });
  const mailError =
    error ||
    (z.object({ persisted: z.literal(true) }).safeParse(result).success
      ? undefined
      : 'Mail was not persisted.');
  if (mailError) {
    sendMailError(req, mailError);
  } else {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: 'Mail persisted in child workspace inbox.' }] },
    });
  }
}

async function handleArchiveChildTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const { error } = await callTrpcMutation(apiBase, 'workspace.archiveChild', {
    parentWorkspaceId: workspaceId,
    childWorkspaceId: args.childWorkspaceId,
    ...(args.removeGitIndexLock === true ? { removeGitIndexLock: true } : {}),
  });
  if (error) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: `Error: ${error}` }], isError: true },
    });
  } else {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: 'Child workspace archived successfully.' }] },
    });
  }
}

async function handleListProjectsTool(
  req: JsonRpcRequest,
  { apiBase }: WorkspaceToolContext
): Promise<void> {
  const { result, error } = await callTrpcQuery(apiBase, 'project.list');
  if (error) {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { content: [{ type: 'text', text: `Error: ${error}` }], isError: true },
    });
    return;
  }
  const projects = result as Array<{ id: string; name: string; slug: string }> | undefined;
  const text =
    projects && projects.length > 0
      ? projects.map((p) => `- ${p.name} (id: ${p.id}, slug: ${p.slug})`).join('\n')
      : 'No projects found.';
  send({
    jsonrpc: '2.0',
    id: req.id,
    result: { content: [{ type: 'text', text }] },
  });
}

async function handleListChildrenTool(
  req: JsonRpcRequest,
  { workspaceId, apiBase }: WorkspaceToolContext
): Promise<void> {
  const { result, error } = await callTrpcQuery(apiBase, 'workspace.listChildren', {
    parentWorkspaceId: workspaceId,
  });
  const text = error ? `Error: ${error}` : formatChildList(result);
  send({
    jsonrpc: '2.0',
    id: req.id,
    result: { content: [{ type: 'text', text }], ...(error ? { isError: true } : {}) },
  });
}

const childIdList = z.array(z.string().min(1)).min(1).max(50).optional();
const prIdList = z.array(z.string().min(1)).min(1).max(100).optional();

async function handleWakeChildrenTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const parsedArgs = z.object({ childWorkspaceIds: childIdList }).safeParse(args);
  if (!parsedArgs.success) {
    sendMailError(req, `Invalid arguments: ${parsedArgs.error.issues[0]?.message ?? 'invalid'}`);
    return;
  }
  const { result, error } = await callTrpcMutation(apiBase, 'workspace.wakeChildren', {
    parentWorkspaceId: workspaceId,
    ...parsedArgs.data,
  });
  const text = error ? `Error: ${error}` : formatWakeResults(result);
  send({
    jsonrpc: '2.0',
    id: req.id,
    result: {
      content: [{ type: 'text', text }],
      ...(text.startsWith('Error:') ? { isError: true } : {}),
    },
  });
}

async function handleRunChildReviewsTool(
  req: JsonRpcRequest,
  { workspaceId, args, apiBase }: WorkspaceToolContext
): Promise<void> {
  const parsedArgs = z.object({ childWorkspaceIds: childIdList, prIds: prIdList }).safeParse(args);
  if (!parsedArgs.success) {
    sendMailError(req, `Invalid arguments: ${parsedArgs.error.issues[0]?.message ?? 'invalid'}`);
    return;
  }
  const { result, error } = await callTrpcMutation(
    apiBase,
    'adversarialReview.triggerForChildren',
    { parentWorkspaceId: workspaceId, ...parsedArgs.data }
  );
  if (error) {
    sendMailError(req, error);
    return;
  }
  const text = formatReviewBatch(result);
  send({
    jsonrpc: '2.0',
    id: req.id,
    result: {
      content: [{ type: 'text', text }],
      ...(text.startsWith('Error:') ? { isError: true } : {}),
    },
  });
}

async function childWorkspacesEnabled(apiBase: string): Promise<boolean> {
  const { result, error } = await callTrpcQuery(apiBase, 'userSettings.get');
  if (error) {
    throw new Error(error);
  }
  return z.object({ childWorkspacesEnabled: z.boolean() }).parse(result).childWorkspacesEnabled;
}

async function dispatchToolCall(
  req: JsonRpcRequest,
  params: z.infer<typeof toolCallSchema>,
  workspaceId: string,
  hasParent: boolean,
  apiBase: string,
  workflow: string
): Promise<void> {
  const args = params.arguments;
  if (params.name === LINEAR_ISSUE_TOOL.name) {
    const result = await callLinearIssueTool({ workspaceId, apiBase, query: callTrpcQuery });
    send({ jsonrpc: '2.0', id: req.id, result });
    return;
  }
  if (WORKSPACE_MAIL_TOOLS.some((tool) => tool.name === params.name)) {
    const result = await callWorkspaceMailTool({
      name: params.name,
      args,
      workspaceId,
      apiBase,
      query: callTrpcQuery,
      mutate: callTrpcMutation,
    });
    send({ jsonrpc: '2.0', id: req.id, result });
    return;
  }
  if (AUTOMATION_AUTHORING_TOOLS.some((tool) => tool.name === params.name)) {
    const result = await callAutomationAuthoringTool({
      name: params.name,
      args,
      workspaceId,
      apiBase,
      query: callTrpcQuery,
      mutate: callTrpcMutation,
    });
    send({ jsonrpc: '2.0', id: req.id, result });
    return;
  }
  const childTool = childWorkspaceTools.find(({ name }) => name === params.name);
  if (childTool) {
    if (!(await childWorkspacesEnabled(apiBase))) {
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: 'Child workspaces are disabled in Settings' }],
          isError: true,
        },
      });
      return;
    }
    if (
      childTool.hasParent === hasParent &&
      (!childTool.interactiveOnly || isInteractiveChatWorkflow(workflow))
    ) {
      await childTool.handle(req, { workspaceId, args, apiBase });
      return;
    }
  }
  send({
    jsonrpc: '2.0',
    id: req.id,
    error: { code: -32_601, message: `Unknown tool: ${params.name}` },
  });
}

async function handleRequest(
  req: JsonRpcRequest,
  workspaceId: string,
  parentId: string,
  workflow: string,
  apiBase: string,
  slackAccess: SlackThreadToolAccess | null,
  widgetToken: string | undefined,
  workspacePrToken: string | undefined,
  chiefOfStaffToken: string | undefined
): Promise<void> {
  const hasParent = parentId.length > 0;

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'factory-factory-child-workspace', version: '1.0.0' },
        ...(workspacePrToken
          ? {
              instructions:
                'After a successful PR creation, pass the exact URL returned by GitHub to link_pull_request and verify the link with list_linked_pull_requests. If the tool is unavailable to you, report the exact URL to your owning session so it can register the PR.',
            }
          : {}),
      },
    });
    return;
  }

  if (req.method === 'notifications/initialized') {
    return;
  }

  if (req.method === 'tools/list') {
    const childToolsEnabled = await childWorkspacesEnabled(apiBase).catch(() => false);
    const workspaceTools = childToolsEnabled
      ? childWorkspaceTools
          .filter((tool) => tool.hasParent === hasParent)
          .filter((tool) => !tool.interactiveOnly || isInteractiveChatWorkflow(workflow))
          .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      : [];
    const tools = [
      ...workspaceTools,
      LINEAR_ISSUE_TOOL,
      ...WORKSPACE_MAIL_TOOLS,
      ...AUTOMATION_AUTHORING_TOOLS,
      ...listSlackThreadTools(slackAccess),
      ...listWidgetTools(widgetToken),
      ...listWorkspacePrTools(workspacePrToken),
      ...listChiefOfStaffTools(chiefOfStaffToken),
    ];
    send({ jsonrpc: '2.0', id: req.id, result: { tools } });
    return;
  }

  if (req.method === 'tools/call') {
    const params = toolCallSchema.parse(req.params);
    const result =
      (await callWorkspacePrTool(params.name, params.arguments, apiBase, workspacePrToken)) ??
      (await callSlackThreadTool(params.name, params.arguments, apiBase, slackAccess)) ??
      (await callWidgetTool(params.name, params.arguments, apiBase, widgetToken)) ??
      (await callChiefOfStaffTool(params.name, params.arguments, apiBase, chiefOfStaffToken));
    if (result) {
      send({ jsonrpc: '2.0', id: req.id, result });
    } else {
      await dispatchToolCall(req, params, workspaceId, hasParent, apiBase, workflow);
    }
    return;
  }

  send({
    jsonrpc: '2.0',
    id: req.id,
    error: { code: -32_601, message: `Method not found: ${req.method}` },
  });
}

// Standalone entry point. Context is passed as a validated command-line argument.
{
  const { workspaceId, parentId, workflow, apiBase } = z
    .strictObject({
      workspaceId: z.string().min(1),
      parentId: z.string(),
      workflow: z.string().default(''),
      apiBase: z.url(),
    })
    .parse(JSON.parse(process.argv[2] ?? '{}'));
  const environment = configService.getChildProcessEnv();
  const token = environment[slackThreadMcpGrantEnv];
  const slackAccess =
    token && /^ffst_[A-Za-z0-9_-]{43}$/.test(token)
      ? { token, canReply: environment[slackThreadMcpReplyEnv] === '1' }
      : null;

  const widgetToken = environment[widgetMcpGrantEnv];
  const workspacePrToken = environment[workspacePrMcpGrantEnv];
  const chiefOfStaffToken = environment[chiefOfStaffMcpGrantEnv];

  const rl = createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    let req: JsonRpcRequest;
    try {
      req = requestSchema.parse(JSON.parse(line));
    } catch {
      return;
    }
    // Notifications have no id — skip
    if (req.id === undefined || req.id === null) {
      return;
    }
    handleRequest(
      req,
      workspaceId,
      parentId,
      workflow,
      apiBase,
      slackAccess,
      widgetToken,
      workspacePrToken,
      chiefOfStaffToken
    ).catch((err) => {
      send({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32_603, message: err instanceof Error ? err.message : String(err) },
      });
    });
  });
}
