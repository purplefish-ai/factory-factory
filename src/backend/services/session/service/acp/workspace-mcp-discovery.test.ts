import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { getChildWorkspaceMcpServerConfig } from './child-workspace-mcp-server';

const prGrant = 'ffpr_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG';

// 30 s: each case starts its own server (Node with tsx, loading the MCP server).
it.each([
  { parentWorkspaceId: null, enabled: true, settingsFailure: null },
  { parentWorkspaceId: 'parent-workspace', enabled: true, settingsFailure: null },
  { parentWorkspaceId: null, enabled: false, settingsFailure: null },
  { parentWorkspaceId: 'parent-workspace', enabled: false, settingsFailure: null },
  { parentWorkspaceId: null, enabled: false, settingsFailure: 'http' },
  { parentWorkspaceId: null, enabled: false, settingsFailure: 'malformed' },
])(
  'advertises safe tools and rejects recovery controls (parent=$parentWorkspaceId, enabled=$enabled, failure=$settingsFailure)',
  async ({ parentWorkspaceId, enabled, settingsFailure }) => {
    let calls = 0;
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/api/trpc/userSettings.get')) {
        if (settingsFailure) {
          res.statusCode = settingsFailure === 'http' ? 503 : 200;
          res.end(
            JSON.stringify(
              settingsFailure === 'http'
                ? { error: { json: { message: 'Settings unavailable' } } }
                : { result: { data: { json: { childWorkspacesEnabled: 'invalid' } } } }
            )
          );
          return;
        }
        res.end(
          JSON.stringify({ result: { data: { json: { childWorkspacesEnabled: enabled } } } })
        );
        return;
      }
      calls += 1;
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
        workspaceId: 'author',
        parentWorkspaceId,
        apiBaseUrl: `http://127.0.0.1:${address.port}`,
      });
      const child = spawn(config.command, config.args, {
        cwd: tmpdir(),
        env: {
          ...process.env,
          ...config.env,
          FF_WORKSPACE_PR_MCP_GRANT: enabled ? undefined : prGrant,
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const forbidden = [
        'automation.updateSaved',
        'update_saved_agent',
        'agent.setEnabled',
        'activate_agent',
        'resolve_agent_run',
        'agent.recover',
        'automation.recoveryTarget',
        'recoveryTarget',
        'recovery_target',
        'automation.inspectRun',
        'inspectRun',
        'inspect_agent_run',
        'automation.resolveAmbiguousRun',
        'resolveAmbiguousRun',
        'agent.activate',
        'agent.pause',
        'setEnabled',
      ];
      const messages = [
        JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }),
        ...(settingsFailure
          ? [
              JSON.stringify({
                jsonrpc: '2.0',
                id: 1000,
                method: 'tools/call',
                params: {
                  name: 'spawn_child_workspace',
                  arguments: { projectId: 'project', name: 'Child' },
                },
              }),
            ]
          : []),
        ...forbidden.flatMap((name, index) =>
          ['RESOLVE', 'ABANDON', 'RETRY'].map((action, actionIndex) =>
            JSON.stringify({
              jsonrpc: '2.0',
              id: index * 3 + actionIndex + 1,
              method: 'tools/call',
              params: {
                name,
                arguments: {
                  projectId: 'project',
                  agentId: 'agent',
                  runId: 'run',
                  claim: {
                    status: 'CLAIMED',
                    runId: 'run',
                    workerGeneration: 1,
                    attemptGeneration: 1,
                    reservedWorkspaceId: 'workspace',
                    reservedSessionId: 'session',
                    initialMessageId: 'original',
                  },
                  attempt: {
                    runId: 'run',
                    sessionId: 'session',
                    messageId: 'current',
                    sendAttemptId: 'send',
                    workerGeneration: 1,
                    attemptGeneration: 1,
                  },
                  action,
                },
              },
            })
          )
        ),
      ].join('\n');
      child.stdin.end(`${messages}\n`);
      expect((await once(child, 'close'))[0]).toBe(0);
      expect(stderr).toBe('');
      const responses = stdout
        .trim()
        .split('\n')
        .map((line) =>
          z
            .object({
              id: z.number(),
              result: z.object({ tools: z.array(z.object({ name: z.string() })) }).optional(),
              error: z.object({ code: z.number(), message: z.string() }).optional(),
            })
            .parse(JSON.parse(line))
        );
      const names = responses.find((row) => row.id === 0)!.result!.tools.map((tool) => tool.name);
      expect(names).toEqual([
        ...(!enabled
          ? []
          : parentWorkspaceId
            ? ['send_message_to_parent']
            : [
                'list_projects',
                'list_child_workspaces',
                'spawn_child_workspace',
                'send_message_to_child',
                'archive_child_workspace',
              ]),
        'get_linear_issue',
        'list_mail',
        'read_mail',
        'ack_mail',
        'list_automation_sources',
        'propose_automation',
        'get_automation_proposal',
        ...(!enabled ? ['link_pull_request', 'list_linked_pull_requests'] : []),
      ]);
      const recoveryResponses = responses.filter((row) => row.id > 0 && row.id < 1000);
      expect(recoveryResponses).toHaveLength(forbidden.length * 3);
      expect(recoveryResponses.every((row) => row.error?.code === -32_601)).toBe(true);
      if (settingsFailure) {
        expect(responses.find((row) => row.id === 1000)).toMatchObject({
          error: { code: -32_603 },
        });
      }
      expect(calls).toBe(0);
    } finally {
      server.close();
      await once(server, 'close');
    }
  },
  30_000
);
