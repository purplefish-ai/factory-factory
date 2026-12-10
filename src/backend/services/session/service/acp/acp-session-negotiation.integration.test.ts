import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { AcpEventTranslator } from '@/shared/acp-protocol/session-update-translator';
import type { AcpSubagentToolUpdateEvent } from './acp-runtime-events';
import { AcpRuntimeManager } from './acp-runtime-manager';
import type { AcpClientOptions } from './types';

type SessionFixture = {
  sessionId: string;
  requiresPlanCapability?: boolean;
  newUpdates?: Array<{ sessionId?: string; update: Record<string, unknown> }>;
  replayUpdates?: Array<{ sessionId?: string; update: Record<string, unknown> }>;
  afterLoadUpdates?: Array<{ sessionId?: string; update: Record<string, unknown> }>;
  configOptions?: Array<{
    id: string;
    name: string;
    type: 'select';
    category: string;
    currentValue: string;
    options: Array<{ value: string; name: string; description?: string }>;
  }>;
  models?: {
    availableModels: Array<{ modelId: string; name: string }>;
    currentModelId: string;
  };
  modes?: {
    availableModes: Array<{ id: string; name: string }>;
    currentModeId: string;
  };
};

const CLAUDE_SESSION_FIXTURE: SessionFixture = {
  sessionId: 'claude-session-001',
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: 'default',
      options: [
        {
          value: 'default',
          name: 'Default (recommended)',
          description: 'Opus 4.6 · best for complex tasks',
        },
        { value: 'sonnet', name: 'Sonnet 4.5' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
      ],
    },
  ],
};

const CODEX_SESSION_FIXTURE: SessionFixture = {
  sessionId: 'codex-session-001',
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: 'gpt-5-codex',
      options: [
        { value: 'gpt-5-codex', name: 'GPT-5 Codex' },
        { value: 'gpt-5-codex-mini', name: 'GPT-5 Codex Mini' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue: 'code',
      options: [
        { value: 'ask', name: 'Ask' },
        { value: 'code', name: 'Code' },
      ],
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning Effort',
      type: 'select',
      category: 'thought_level',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    },
  ],
  modes: {
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'code', name: 'Code' },
    ],
    currentModeId: 'code',
  },
};

function createFakeAcpBinary(tempDir: string, fileName: string, fixture: SessionFixture): string {
  const binaryPath = join(tempDir, fileName);
  const script = `#!/usr/bin/env node
const sessionFixture = ${JSON.stringify(fixture)};

let buffer = '';

function sendResult(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
}

function sendError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\\n');
}

function sendUpdates(entries) {
  for (const entry of entries ?? []) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: entry.sessionId ?? sessionFixture.sessionId, update: entry.update } }) + '\\n');
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newlineIndex = buffer.indexOf('\\n');

  while (newlineIndex !== -1) {
    const line = buffer.slice(0, newlineIndex).trim();
    buffer = buffer.slice(newlineIndex + 1);
    newlineIndex = buffer.indexOf('\\n');

    if (!line) {
      continue;
    }

    let request;
    try {
      request = JSON.parse(line);
    } catch {
      continue;
    }

    if (typeof request?.id === 'undefined' || typeof request?.method !== 'string') {
      continue;
    }

    switch (request.method) {
      case 'initialize':
        if (sessionFixture.requiresPlanCapability && !request.params?.clientCapabilities?.plan) {
          sendError(request.id, -32602, 'Missing plan capability');
          break;
        }
        sendResult(request.id, {
          protocolVersion: request.params?.protocolVersion ?? 1,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: 'fake-acp-adapter', version: '0.0.1' },
        });
        break;

      case 'session/new':
        sendUpdates(sessionFixture.newUpdates);
        sendResult(request.id, sessionFixture);
        break;

      case 'session/load':
        sendUpdates(sessionFixture.replayUpdates);
        sendResult(request.id, sessionFixture);
        for (const entry of sessionFixture.afterLoadUpdates ?? []) {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: entry.sessionId ?? sessionFixture.sessionId, update: entry.update } }) + '\\n');
        }
        break;

      case 'session/set_config_option':
        sendResult(request.id, { configOptions: sessionFixture.configOptions });
        break;

      default:
        sendError(request.id, -32601, 'Method not found');
        break;
    }
  }
});
`;

  writeFileSync(binaryPath, script, { mode: 0o755 });
  return binaryPath;
}

function defaultContext() {
  return { workspaceId: 'workspace-1', workingDir: process.cwd() };
}

function getOptionValues(option: SessionConfigOption | undefined): string[] {
  if (!(option?.type === 'select' && Array.isArray(option.options))) {
    return [];
  }

  return option.options.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      return [];
    }
    const single = entry as { value?: string };
    if (typeof single.value === 'string') {
      return [single.value];
    }
    const group = entry as { options?: Array<{ value?: string }> };
    if (!Array.isArray(group.options)) {
      return [];
    }
    return group.options
      .map((opt) => opt.value)
      .filter((value): value is string => typeof value === 'string');
  });
}

function getOptionByValue(
  option: SessionConfigOption | undefined,
  value: string
): { value: string; name?: string } | null {
  if (!(option?.type === 'select' && Array.isArray(option.options))) {
    return null;
  }

  for (const entry of option.options) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const single = entry as { value?: string; name?: string };
    if (single.value === value) {
      return { value: single.value, name: single.name };
    }
    const group = entry as { options?: Array<{ value?: string; name?: string }> };
    if (!Array.isArray(group.options)) {
      continue;
    }
    const nested = group.options.find((nestedEntry) => nestedEntry.value === value);
    if (nested) {
      return { value: nested.value ?? value, name: nested.name };
    }
  }

  return null;
}

describe('ACP session negotiation integration', () => {
  let manager: AcpRuntimeManager;
  let tempDir: string;

  beforeEach(() => {
    manager = new AcpRuntimeManager();
    tempDir = mkdtempSync(join(tmpdir(), 'ff-acp-negotiation-'));
  });

  afterEach(async () => {
    await manager.stopAllClients();
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('delivers a setup notice only for the installed ACP session ID', async () => {
    const fixture: SessionFixture = {
      ...CLAUDE_SESSION_FIXTURE,
      newUpdates: [
        {
          sessionId: 'foreign-session',
          update: { sessionUpdate: 'notice', severity: 'warning', title: 'Foreign notice' },
        },
        {
          update: { sessionUpdate: 'notice', severity: 'warning', title: 'New session notice' },
        },
      ],
    };
    const binaryPath = createFakeAcpBinary(tempDir, 'setup-notice-acp', fixture);
    const notices: string[] = [];
    await manager.getOrCreateClient(
      'new-session',
      {
        provider: 'CLAUDE',
        sessionId: 'new-session',
        workingDir: process.cwd(),
        adapterBinaryPath: binaryPath,
      },
      {
        onAcpEvent: (_sid, event) => {
          if (event.type === 'acp_session_update' && event.update.sessionUpdate === 'notice') {
            notices.push(event.update.title);
          }
        },
      },
      defaultContext()
    );

    expect(notices).toEqual(['New session notice']);
  });

  it.each(['CLAUDE', 'CODEX'] as const)(
    'does not resurrect replayed work on %s resume',
    async (provider) => {
      const fixture = {
        ...CLAUDE_SESSION_FIXTURE,
        replayUpdates: [
          {
            update: {
              sessionUpdate: 'subagent_spawned',
              subagentSessionId: 'old-child',
              name: 'Historical research',
            },
          },
          {
            sessionId: 'old-child',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Retained child output' },
            },
          },
          {
            update: {
              sessionUpdate: 'async_task_spawned',
              asyncTaskId: 'old-task',
              taskType: 'task',
              name: 'Old task',
            },
          },
          {
            update: {
              sessionUpdate: 'async_task_spawned',
              asyncTaskId: 'preview',
              taskType: 'shell',
              name: 'Preview server',
            },
          },
          {
            update: {
              sessionUpdate: 'session_info_update',
              _meta: { jetbrains: { air: { goal: { status: 'active' } } } },
            },
          },
        ],
      };
      const binaryPath = createFakeAcpBinary(tempDir, 'replaying-acp', fixture);
      const activity: boolean[] = [];
      const handle = await manager.getOrCreateClient(
        'resumed',
        {
          provider,
          sessionId: 'resumed',
          workingDir: process.cwd(),
          adapterBinaryPath: binaryPath,
          resumeProviderSessionId: fixture.sessionId,
        },
        {
          onAcpEvent: (_id, event) => {
            if (event.type === 'acp_task_status_changed') {
              activity.push(event.active);
            }
          },
        },
        defaultContext()
      );

      expect(activity).not.toContain(true);
      expect(manager.isSessionWorking('resumed')).toBe(false);
      expect(handle.nativeSessionTracker?.getBackgroundWork()).toEqual({
        backgroundTasks:
          provider === 'CODEX'
            ? [{ id: '["claude-session-001","preview"]', name: 'Preview server', kind: 'shell' }]
            : [],
        runningSubagents: 0,
        activeGoals: 0,
      });
      expect(handle.nativeSessionTracker?.list({ limit: 10 }).subagents).toMatchObject([
        { id: 'old-child', status: 'interrupted' },
      ]);
      expect(
        handle.nativeSessionTracker?.read({ subagentId: 'old-child', limit: 10 }).updates
      ).toMatchObject([
        { sessionUpdate: 'agent_message_chunk', content: { text: 'Retained child output' } },
      ]);
    }
  );

  it.each([true, false])(
    'scopes early directed messages and checks activity when root content is present: %s',
    async (rootHasContent) => {
      const fixture: SessionFixture = {
        ...CLAUDE_SESSION_FIXTURE,
        newUpdates: [
          {
            sessionId: 'foreign-session',
            update: {
              sessionUpdate: 'session_message',
              messageId: 'same-id',
              content: [{ type: 'text', text: 'Foreign message' }],
            },
          },
          {
            update: {
              sessionUpdate: 'session_message',
              messageId: 'same-id',
              content: rootHasContent ? [{ type: 'text', text: 'Root message' }] : null,
            },
          },
          {
            sessionId: 'foreign-session',
            update: {
              sessionUpdate: 'session_message_chunk',
              messageId: 'same-id',
              content: { type: 'text', text: 'foreign chunk' },
            },
          },
          {
            update: {
              sessionUpdate: 'session_message_chunk',
              messageId: 'same-id',
              content: { type: 'text', text: rootHasContent ? 'root chunk' : '' },
            },
          },
        ],
      };
      const receive = vi.fn();
      await manager.getOrCreateClient(
        'new-session',
        {
          provider: 'CLAUDE',
          sessionId: 'new-session',
          workingDir: process.cwd(),
          adapterBinaryPath: createFakeAcpBinary(tempDir, 'new-messages-acp', fixture),
        },
        {
          onAcpEvent: (_id, event) => {
            if (
              event.type === 'acp_session_update' &&
              (event.update.sessionUpdate === 'session_message' ||
                event.update.sessionUpdate === 'session_message_chunk')
            ) {
              receive(event.update.content);
            }
          },
        },
        defaultContext()
      );
      expect(receive.mock.calls).toEqual(
        rootHasContent
          ? [[[{ type: 'text', text: 'Root message' }]], [{ type: 'text', text: 'root chunk' }]]
          : [[null], [{ type: 'text', text: '' }]]
      );
      expect(
        manager.hasObservedEmptyProviderSession('new-session', 'CLAUDE', fixture.sessionId)
      ).toBe(!rootHasContent);
    }
  );

  it('loads nested native-only subagents and activates only state after the load reply', async () => {
    const fixture: SessionFixture = {
      ...CLAUDE_SESSION_FIXTURE,
      replayUpdates: [
        { update: { sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Coordinator' } },
        {
          update: {
            sessionUpdate: 'session_message',
            messageId: 'task',
            senderSessionId: CLAUDE_SESSION_FIXTURE.sessionId,
            recipientSessionId: 'child',
            content: [{ type: 'text', text: 'Delegate research' }],
          },
        },
        {
          sessionId: 'foreign',
          update: {
            sessionUpdate: 'session_message',
            messageId: 'task',
            content: [{ type: 'text', text: 'Foreign update' }],
          },
        },
        {
          sessionId: 'child',
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: 'nested',
            title: 'Researcher',
            state: { state: 'running' },
            capabilities: { cancel: {} },
          },
        },
        {
          sessionId: 'nested',
          update: {
            sessionUpdate: 'session_message',
            messageId: 'task',
            senderSessionId: 'child',
            recipientSessionId: 'nested',
            content: [{ type: 'text', text: 'Check the implementation' }],
          },
        },
      ],
      afterLoadUpdates: [
        {
          sessionId: 'child',
          update: {
            sessionUpdate: 'subagent_update',
            sessionId: 'nested',
            state: { state: 'running' },
          },
        },
      ],
    };
    const id = 'native-history';
    const rootDirected = vi.fn();
    const handle = await manager.getOrCreateClient(
      id,
      {
        provider: 'CLAUDE',
        sessionId: id,
        workingDir: process.cwd(),
        adapterBinaryPath: createFakeAcpBinary(tempDir, 'native-acp', fixture),
        resumeProviderSessionId: fixture.sessionId,
      },
      {
        onAcpEvent: (_id, event) => {
          if (
            event.type === 'acp_session_update' &&
            (event.update.sessionUpdate === 'session_message' ||
              event.update.sessionUpdate === 'session_message_chunk')
          ) {
            rootDirected(event);
          }
        },
      },
      defaultContext()
    );

    await vi.waitFor(() =>
      expect(handle.nativeSessionTracker?.list({ limit: 10 }).subagents).toMatchObject([
        { id: 'child', status: 'unknown', createdAt: null },
        { id: 'nested', status: 'running', createdAt: null },
      ])
    );
    expect(rootDirected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        acpSessionId: fixture.sessionId,
        isHistoryReplay: true,
        update: expect.objectContaining({
          messageId: 'task',
          content: [{ type: 'text', text: 'Delegate research' }],
        }),
      })
    );
    expect(
      handle.nativeSessionTracker?.list({ limit: 10 }).subagents[1]?.stopControl
    ).toBeUndefined();
    expect(
      handle.nativeSessionTracker?.read({ subagentId: 'nested', limit: 10 }).updates
    ).toMatchObject([
      {
        sessionUpdate: 'session_message',
        senderSessionId: 'child',
        content: [{ type: 'text', text: 'Check the implementation' }],
      },
    ]);
  });

  const claudeReplay = it.each([
    [
      'github.com',
      { HOME: '/tmp/claude-home', GH_HOST: 'GitHub.COM', GIT_CONFIG_COUNT: '0' },
      false,
    ],
    ['repository', { HOME: '/tmp/claude-home', GH_REPO: 'different/repository' }, true],
    ['host', { HOME: 'relative-home', GH_HOST: 'git.example.test' }, true],
    ['empty Git directory', { HOME: '/tmp/claude-home', GIT_DIR: '' }, true],
    ['Git common directory', { HOME: '/tmp/claude-home', GIT_COMMON_DIR: '/tmp/other' }, true],
    ['Git config', { HOME: '/tmp/claude-home', GIT_CONFIG_PARAMETERS: 'example' }, true],
    ['Git config count', { HOME: '/tmp/claude-home', GIT_CONFIG_COUNT: '1' }, true],
  ]);

  claudeReplay('keeps live work after Claude replay with %s', async (_label, env, override) => {
    const text: string[] = [];
    const childTools: AcpSubagentToolUpdateEvent[] = [];
    const notices = new Map<string, boolean>();
    manager.configureEnvironment({
      childProcessEnvProvider: () => ({
        PATH: dirname(process.execPath),
        ...env,
        OTHER_ENV: 'does not cross the event boundary',
      }),
    });
    const fixture: SessionFixture = {
      ...CLAUDE_SESSION_FIXTURE,
      replayUpdates: [
        {
          update: {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: 'finished-child',
            name: 'Finished research',
          },
        },
        {
          sessionId: 'finished-child',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'historical-tool',
            title: 'Terminal',
            status: 'pending',
            _meta: { claudeCode: { toolName: 'Bash' } },
          },
        },
        {
          sessionId: 'finished-child',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'historical-tool',
            status: 'completed',
          },
        },
        {
          update: {
            sessionUpdate: 'subagent_state_update',
            subagentSessionId: 'finished-child',
            state: 'completed',
          },
        },
        {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Historical reply' },
          },
        },
        {
          update: { sessionUpdate: 'notice', severity: '_custom', title: 'Load-time notice' },
        },
        {
          sessionId: 'foreign-session',
          update: { sessionUpdate: 'notice', severity: '_custom', title: 'Foreign load notice' },
        },
        {
          update: {
            sessionUpdate: 'session_info_update',
            _meta: { jetbrains: { air: { loadReplayEnd: true, goal: { status: 'active' } } } },
          },
        },
        {
          update: { sessionUpdate: 'notice', severity: '_custom', title: 'Live notice' },
        },
        {
          update: {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: 'live-child',
            name: 'Live child',
          },
        },
        {
          sessionId: 'live-child',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'live-tool',
            title: 'Terminal',
            status: 'pending',
            _meta: { claudeCode: { toolName: 'Bash' } },
          },
        },
        {
          sessionId: 'live-child',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'live-tool',
            status: 'completed',
          },
        },
        {
          update: {
            sessionUpdate: 'subagent_state_update',
            subagentSessionId: 'live-child',
            state: 'completed',
          },
        },
        {
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Live reply after replay marker' },
          },
        },
        {
          update: {
            sessionUpdate: 'async_task_spawned',
            asyncTaskId: 'live-task',
            taskType: 'task',
            name: 'New live work',
          },
        },
      ],
    };
    const binaryPath = createFakeAcpBinary(tempDir, 'replay-end-acp', fixture);
    const handle = await manager.getOrCreateClient(
      'resumed',
      {
        provider: 'CLAUDE',
        sessionId: 'resumed',
        workingDir: process.cwd(),
        adapterBinaryPath: binaryPath,
        resumeProviderSessionId: fixture.sessionId,
      },
      {
        consumeReplayEvent: (_sid, event) =>
          event.type === 'acp_subagent_tool_update' ||
          (event.type === 'acp_session_update' &&
            event.update.sessionUpdate === 'agent_message_chunk'),
        onAcpEvent: (_sid, event) => {
          if (event.type === 'acp_subagent_tool_update') {
            childTools.push(event);
          }
          if (event.type === 'acp_session_update' && event.update.sessionUpdate === 'notice') {
            notices.set(event.update.title, event.isHistoryReplay ?? false);
          }
          if (
            event.type === 'acp_session_update' &&
            event.update.sessionUpdate === 'agent_message_chunk' &&
            event.update.content.type === 'text'
          ) {
            text.push(event.update.content.text);
          }
        },
      },
      defaultContext()
    );

    expect(manager.isSessionWorking('resumed')).toBe(true);
    expect(text).toEqual(['Live reply after replay marker']);
    expect(notices).toEqual(
      new Map([
        ['Load-time notice', false],
        ['Live notice', false],
      ])
    );
    const observation = {
      timestamp: expect.any(Date),
      launchContext: {
        ...(env.HOME === '/tmp/claude-home' ? { homeDirectory: '/tmp/claude-home' } : {}),
        hasRepositoryContextOverride: override,
      },
    };
    expect(childTools).toEqual([
      expect.objectContaining({
        subagentId: 'live-child',
        update: expect.objectContaining({ toolCallId: 'live-tool', status: 'pending' }),
        prCreateObservation: observation,
      }),
      expect.objectContaining({
        subagentId: 'live-child',
        update: expect.objectContaining({ toolCallId: 'live-tool', status: 'completed' }),
        prCreateObservation: observation,
      }),
    ]);
    expect(
      handle.nativeSessionTracker?.read({ subagentId: 'finished-child', limit: 10 }).updates
    ).toMatchObject([
      { sessionUpdate: 'tool_call', toolCallId: 'historical-tool' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'historical-tool' },
    ]);
    expect(handle.nativeSessionTracker?.getBackgroundWork()).toEqual({
      backgroundTasks: [
        { id: '["claude-session-001","live-task"]', name: 'New live work', kind: 'task' },
      ],
      runningSubagents: 0,
      activeGoals: 0,
    });
    expect(handle.nativeSessionTracker?.list({ limit: 10 }).subagents).toMatchObject([
      { id: 'finished-child', status: 'completed' },
      { id: 'live-child', status: 'completed' },
    ]);
  });

  it('negotiates initial CLAUDE session config options and modes', async () => {
    const binaryPath = createFakeAcpBinary(tempDir, 'claude-acp-stub', CLAUDE_SESSION_FIXTURE);

    const options: AcpClientOptions = {
      provider: 'CLAUDE',
      sessionId: 'session-claude-1',
      workingDir: process.cwd(),
      adapterBinaryPath: binaryPath,
    };

    const handle = await manager.getOrCreateClient(
      'session-claude-1',
      options,
      {},
      defaultContext()
    );

    expect(handle.providerSessionId).toBe(CLAUDE_SESSION_FIXTURE.sessionId);

    const modelOption = handle.configOptions.find((option) => option.category === 'model');
    const modeOption = handle.configOptions.find((option) => option.category === 'mode');

    expect(getOptionValues(modelOption)).toEqual(expect.arrayContaining(['default', 'sonnet']));
    expect(getOptionValues(modeOption)).toEqual(expect.arrayContaining(['default', 'plan']));
    expect(handle.configOptions.length).toBe(2);

    const defaultModel = getOptionByValue(modelOption, 'default');
    expect(defaultModel).toEqual({ value: 'default', name: 'Default — Opus 4.6' });
  });

  it('negotiates initial CODEX session config options and modes', async () => {
    const binaryPath = createFakeAcpBinary(
      tempDir,
      'codex-app-server-acp-stub',
      CODEX_SESSION_FIXTURE
    );

    const options: AcpClientOptions = {
      provider: 'CODEX',
      sessionId: 'session-codex-1',
      workingDir: process.cwd(),
      adapterBinaryPath: binaryPath,
    };

    const handle = await manager.getOrCreateClient(
      'session-codex-1',
      options,
      {},
      defaultContext()
    );

    expect(handle.providerSessionId).toBe(CODEX_SESSION_FIXTURE.sessionId);

    const modelOption = handle.configOptions.find((option) => option.category === 'model');
    const modeOption = handle.configOptions.find((option) => option.category === 'mode');
    const reasoningOption = handle.configOptions.find(
      (option) => option.category === 'thought_level'
    );

    expect(getOptionValues(modelOption)).toEqual(
      expect.arrayContaining(['gpt-5-codex', 'gpt-5-codex-mini'])
    );
    expect(getOptionValues(modeOption)).toEqual(expect.arrayContaining(['ask', 'code']));
    expect(getOptionValues(reasoningOption)).toEqual(
      expect.arrayContaining(['low', 'medium', 'high'])
    );

    expect(handle.configOptions.length).toBe(3);
    expect(modelOption?.currentValue).toBe('gpt-5-codex');
    expect(modeOption?.currentValue).toBe('code');
    expect(reasoningOption?.currentValue).toBe('medium');

    expect(getOptionByValue(modeOption, 'ask')).toEqual({ value: 'ask', name: 'Ask' });
    expect(getOptionByValue(modeOption, 'code')).toEqual({ value: 'code', name: 'Code' });
    expect(getOptionByValue(reasoningOption, 'low')).toEqual({ value: 'low', name: 'Low' });
    expect(getOptionByValue(reasoningOption, 'medium')).toEqual({
      value: 'medium',
      name: 'Medium',
    });
    expect(getOptionByValue(reasoningOption, 'high')).toEqual({ value: 'high', name: 'High' });
  });
  it('preserves model and mode fallback for legacy provider responses over stdio', async () => {
    const binaryPath = createFakeAcpBinary(tempDir, 'legacy-acp', {
      sessionId: 'legacy-session',
      models: {
        availableModels: [{ modelId: 'old-model', name: 'Old model' }],
        currentModelId: 'old-model',
      },
      modes: { availableModes: [{ id: 'default', name: 'Default' }], currentModeId: 'default' },
    });
    await expect(
      manager.getOrCreateClient(
        'legacy-session',
        {
          provider: 'CLAUDE',
          sessionId: 'legacy-session',
          workingDir: process.cwd(),
          adapterBinaryPath: binaryPath,
        },
        {},
        defaultContext()
      )
    ).resolves.toMatchObject({
      providerSessionId: 'legacy-session',
      configOptions: [
        expect.objectContaining({ type: 'select', category: 'model', currentValue: 'old-model' }),
        expect.objectContaining({ type: 'select', category: 'mode', currentValue: 'default' }),
      ],
    });
  });

  it('negotiates and decodes identified plan operations over ACP v1 stdio', async () => {
    const items = {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'checks',
        entries: [{ content: 'Verify', priority: 'medium', status: 'in_progress' }],
      },
    };
    const markdown = {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'design', content: '## Design', path: '/tmp/plan.md' },
    };
    const remove = { sessionUpdate: 'plan_removed', planId: 'checks' };
    const fixture = {
      ...CODEX_SESSION_FIXTURE,
      requiresPlanCapability: true,
      replayUpdates: [items, markdown, remove].map((update) => ({ update })),
    };
    const binaryPath = createFakeAcpBinary(tempDir, 'plans-acp', fixture);
    const receive = vi.fn();
    const translator = new AcpEventTranslator({ warn: vi.fn() });
    await manager.getOrCreateClient(
      'plans',
      {
        provider: 'CODEX',
        sessionId: 'plans',
        workingDir: process.cwd(),
        adapterBinaryPath: binaryPath,
        resumeProviderSessionId: fixture.sessionId,
      },
      {
        onAcpEvent: (_id, event) => {
          if (event.type === 'acp_session_update') {
            receive(...translator.translateSessionUpdate(event.update));
          }
        },
      },
      defaultContext()
    );
    expect(receive.mock.calls.flat()).toEqual(
      [items, markdown, remove].map((operation) => ({ type: 'acp_plan_operation', operation }))
    );
  });
});
