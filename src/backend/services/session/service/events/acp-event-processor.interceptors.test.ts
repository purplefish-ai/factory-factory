import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prDetectionInterceptor } from '@/backend/interceptors/pr-detection.interceptor';
import { interceptorRegistry } from '@/backend/interceptors/registry';
import { prSnapshotService } from '@/backend/services/github';
import { AcpNativeSessionTracker } from '@/backend/services/session/service/acp/acp-native-session-tracker';
import { acpTraceLogger } from '@/backend/services/session/service/logging/acp-trace-logger.service';

vi.mock('@/backend/services/github', () => ({
  prSnapshotService: {
    attachToolDiscoveredPRAndRefresh: vi.fn().mockResolvedValue({
      outcome: 'attached',
      prId: 'local-pr',
      syncStatus: 'synced',
    }),
  },
}));

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  getCurrentProcessEnv: () => ({ ...process.env }),
}));

vi.mock('@/backend/interceptors/registry', () => ({
  interceptorRegistry: {
    notifyToolStart: vi.fn(),
    notifyToolComplete: vi.fn(),
  },
}));

vi.mock('@/backend/services/session/service/logging/acp-trace-logger.service', () => ({
  acpTraceLogger: { log: vi.fn() },
}));

vi.mock('@/backend/services/session/service/logging/session-file-logger.service', () => ({
  sessionFileLogger: { log: vi.fn() },
}));

import type { AcpEventProcessorDependencies } from './acp-event-processor';
import { AcpEventProcessor } from './acp-event-processor';

function makeDeps(): AcpEventProcessorDependencies {
  return {
    runtimeManager: {
      getClient: vi.fn(),
      isSessionWorking: vi.fn().mockReturnValue(true),
      isSessionPromptInFlight: vi.fn().mockReturnValue(false),
    } as unknown as AcpEventProcessorDependencies['runtimeManager'],
    sessionDomainService: {
      getRuntimeSnapshot: vi.fn().mockReturnValue({ phase: 'idle' }),
      setRuntimeSnapshot: vi.fn(),
      emitDelta: vi.fn(),
      appendClaudeEvent: vi.fn().mockReturnValue({ order: 0 }),
      upsertClaudeEvent: vi.fn(),
      allocateOrder: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionDomainService'],
    sessionPermissionService: {
      createPermissionBridge: vi.fn().mockReturnValue({ cancelAll: vi.fn() }),
      handlePermissionRequest: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionPermissionService'],
    sessionConfigService: {
      applyConfigOptionsUpdateDelta: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionConfigService'],
    onToolCallTimeout: vi.fn(),
  };
}

const PR_URL = 'https://github.com/purplefish-ai/factory-factory/pull/2648';
const launchContext = { homeDirectory: '/tmp/claude-home', hasRepositoryContextOverride: false };

function sendChildUpdate(
  onAcpEvent: ReturnType<typeof makeProcessor>['onAcpEvent'],
  subagentId: string,
  update: Record<string, unknown>,
  timestamp: Date
) {
  const event = {
    type: 'acp_subagent_tool_update' as const,
    subagentId,
    update: update as never,
    prCreateObservation: { timestamp, launchContext },
  };
  onAcpEvent('db-session-1', event);
}

function makeProcessor() {
  const deps = makeDeps();
  const processor = new AcpEventProcessor(deps);
  processor.registerSessionContext('db-session-1', {
    workspaceId: 'workspace-1',
    workingDir: '/tmp/workspace-1',
    provider: 'CLAUDE',
  });
  const { onAcpEvent } = processor.createRuntimeEventHandler('db-session-1');
  if (!onAcpEvent) {
    throw new Error('Expected an ACP runtime event handler');
  }
  return { deps, processor, onAcpEvent };
}

/** Claude announces a Bash call first, then its command, output and exit separately. */
function claudeBashUpdates(toolCallId: string, command: string, output: string) {
  return [
    {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Terminal',
      kind: 'execute',
      status: 'pending',
      content: [{ type: 'terminal', terminalId: toolCallId }],
      _meta: { claudeCode: { toolName: 'Bash' }, terminal_info: { terminal_id: toolCallId } },
    },
    { sessionUpdate: 'tool_call_update', toolCallId, title: command },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      rawInput: { command, description: 'Open the PR' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      _meta: { terminal_output_delta: { terminal_id: toolCallId, data: output } },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
      _meta: { terminal_exit: { terminal_id: toolCallId, exit_code: 0, signal: null } },
    },
  ] as const;
}

describe('AcpEventProcessor tool interceptors', () => {
  beforeEach(() => {
    vi.mocked(interceptorRegistry.notifyToolComplete).mockReset();
    vi.mocked(interceptorRegistry.notifyToolStart).mockClear();
    vi.mocked(acpTraceLogger.log).mockClear();
    vi.mocked(prSnapshotService.attachToolDiscoveredPRAndRefresh).mockClear();
  });

  it('gives interceptors the command Claude sends after announcing a tool call', () => {
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'gh pr create --fill', `${PR_URL}\n`)) {
      onAcpEvent('db-session-1', { type: 'acp_session_update', update: update as never });
    }

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      {
        toolUseId: 'toolu_1',
        toolName: 'Bash',
        input: { command: 'gh pr create --fill', description: 'Open the PR' },
        output: { content: `${PR_URL}\n`, isError: false },
      },
      expect.not.objectContaining({ subagentId: expect.anything() })
    );
  });

  it('reports completed sub-agent tool calls without touching the parent transcript', () => {
    const { deps, onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates(
      'toolu_child',
      'gh pr create --head fix-branch --fill',
      `${PR_URL}\n`
    )) {
      onAcpEvent('db-session-1', {
        type: 'acp_subagent_tool_update',
        subagentId: 'child-1',
        update: update as never,
      });
    }

    expect(interceptorRegistry.notifyToolStart).not.toHaveBeenCalled();
    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      {
        toolUseId: 'toolu_child',
        toolName: 'Bash',
        input: { command: 'gh pr create --head fix-branch --fill', description: 'Open the PR' },
        output: { content: `${PR_URL}\n`, isError: false },
      },
      expect.objectContaining({
        sessionId: 'db-session-1',
        workspaceId: 'workspace-1',
        workingDir: '/tmp/workspace-1',
        subagentId: 'child-1',
      })
    );
    expect(deps.sessionDomainService.emitDelta).not.toHaveBeenCalled();
    expect(deps.sessionDomainService.appendClaudeEvent).not.toHaveBeenCalled();
    expect(deps.sessionDomainService.upsertClaudeEvent).not.toHaveBeenCalled();
  });

  it('reports failed sub-agent tool calls as errors', () => {
    const { onAcpEvent } = makeProcessor();
    const send = (update: Record<string, unknown>) =>
      onAcpEvent('db-session-1', {
        type: 'acp_subagent_tool_update',
        subagentId: 'child-1',
        update: update as never,
      });

    send({
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      title: 'gh pr create --fill',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: "/bin/zsh -lc 'gh pr create --fill'" },
    });
    send({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      _meta: { terminal_output_delta: { terminal_id: 'exec-1', data: 'no commits\n' } },
    });
    send({ sessionUpdate: 'tool_call_update', toolCallId: 'exec-1', status: 'failed' });

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'gh pr create --fill',
        input: { command: "/bin/zsh -lc 'gh pr create --fill'" },
        output: { content: 'no commits\n', isError: true },
      }),
      expect.objectContaining({ subagentId: 'child-1' })
    );
  });

  it('retains each raw Bash start across late command and identity updates in interleaved children', () => {
    const { onAcpEvent } = makeProcessor();
    const firstStart = new Date('2026-12-04T15:15:10.050Z');
    const secondStart = new Date('2026-12-04T15:15:12.100Z');
    const firstCompletion = new Date('2026-12-04T15:15:20.150Z');
    const secondCompletion = new Date('2026-12-04T15:15:19.600Z');
    const command = 'gh pr create --head fix --base main';
    const first = claudeBashUpdates('shared-tool-id', command, 'first output');
    const second = claudeBashUpdates('shared-tool-id', command, 'second output');

    sendChildUpdate(onAcpEvent, 'first-child', { ...first[0], _meta: undefined }, firstStart);
    sendChildUpdate(
      onAcpEvent,
      'second-child',
      { ...second[0], status: 'in_progress' },
      secondStart
    );
    const updatedAt = new Date('2026-12-04T15:15:14.200Z');
    sendChildUpdate(onAcpEvent, 'first-child', { ...first[0], _meta: undefined }, updatedAt);
    sendChildUpdate(
      onAcpEvent,
      'first-child',
      { sessionUpdate: 'tool_call_update', toolCallId: 'shared-tool-id', _meta: first[0]._meta },
      updatedAt
    );
    for (const update of first.slice(1, -1)) {
      sendChildUpdate(onAcpEvent, 'first-child', update, updatedAt);
    }
    for (const update of second.slice(1, -1)) {
      sendChildUpdate(onAcpEvent, 'second-child', update, updatedAt);
    }
    sendChildUpdate(onAcpEvent, 'second-child', second[4], secondCompletion);
    sendChildUpdate(onAcpEvent, 'first-child', first[4], firstCompletion);

    expect(vi.mocked(interceptorRegistry.notifyToolComplete).mock.calls).toEqual([
      [
        expect.objectContaining({
          startedAt: secondStart,
          prCreateLaunchContext: launchContext,
          input: { command, description: 'Open the PR' },
          output: { content: 'second output', isError: false },
        }),
        expect.objectContaining({ subagentId: 'second-child', timestamp: secondCompletion }),
      ],
      [
        expect.objectContaining({
          startedAt: firstStart,
          prCreateLaunchContext: launchContext,
          input: { command, description: 'Open the PR' },
          output: { content: 'first output', isError: false },
        }),
        expect.objectContaining({ subagentId: 'first-child', timestamp: firstCompletion }),
      ],
    ]);
  });

  it.each([
    ['only a completion', 'tool_call', 'completed', 'Bash'],
    ['only a progress update', 'tool_call_update', 'in_progress', 'Bash'],
    ['a Bash title without provider identity', 'tool_call', 'pending', undefined],
    ['a differently identified tool', 'tool_call', 'pending', 'Read'],
  ])('omits recovery evidence for %s', (_label, sessionUpdate, status, toolName) => {
    const { onAcpEvent } = makeProcessor();
    const timestamp = new Date('2026-12-04T15:15:10Z');
    const update = {
      sessionUpdate,
      status,
      title: 'Bash',
      toolCallId: 'toolu_child',
      _meta: { claudeCode: { toolName } },
      rawInput: { command: 'gh pr create --head fix --base main' },
    };
    sendChildUpdate(onAcpEvent, 'child-1', { ...update, rawOutput: 'Created' }, timestamp);
    if (status !== 'completed') {
      sendChildUpdate(
        onAcpEvent,
        'child-1',
        { ...update, sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: 'Created' },
        timestamp
      );
    }

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    const [toolEvent] = vi.mocked(interceptorRegistry.notifyToolComplete).mock.calls[0] ?? [];
    expect(toolEvent).not.toHaveProperty('startedAt');
    expect(toolEvent).not.toHaveProperty('prCreateLaunchContext');
  });

  it('forwards completion without recovery evidence after evicting the start', () => {
    const { onAcpEvent } = makeProcessor();
    const timestamp = new Date('2026-12-04T15:15:10Z');
    const first = {
      sessionUpdate: 'tool_call',
      toolCallId: 'evicted-tool',
      title: 'Bash',
      status: 'pending',
      _meta: { claudeCode: { toolName: 'Bash' } },
    };
    sendChildUpdate(onAcpEvent, 'child-1', first, timestamp);
    for (let index = 0; index < 1000; index++) {
      sendChildUpdate(onAcpEvent, 'child-2', { ...first, toolCallId: `tool-${index}` }, timestamp);
    }
    const progress = { ...first, sessionUpdate: 'tool_call_update', status: 'in_progress' };
    sendChildUpdate(onAcpEvent, 'child-1', progress, timestamp);
    sendChildUpdate(
      onAcpEvent,
      'child-1',
      { ...progress, status: 'completed', rawOutput: 'Created' },
      timestamp
    );

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    const [toolEvent] = vi.mocked(interceptorRegistry.notifyToolComplete).mock.calls[0] ?? [];
    expect(toolEvent).toMatchObject({ toolUseId: 'evicted-tool', toolName: 'Bash' });
    expect(toolEvent).not.toHaveProperty('startedAt');
    expect(toolEvent).not.toHaveProperty('prCreateLaunchContext');
  });

  it('forwards live child tools after resume while the parent still suppresses its transcript', () => {
    const { processor, onAcpEvent } = makeProcessor();
    processor.setReplaySuppression('db-session-1', true);
    const handler = processor.createRuntimeEventHandler('db-session-1');

    for (const update of claudeBashUpdates('toolu_live', 'gh pr create --fill', PR_URL)) {
      const event = {
        type: 'acp_subagent_tool_update' as const,
        subagentId: 'child-1',
        update: update as never,
        prCreateObservation: { timestamp: new Date('2026-12-04T15:15:10Z'), launchContext },
      };
      expect(handler.consumeReplayEvent?.('db-session-1', event)).toBe(false);
      onAcpEvent('db-session-1', event);
    }

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      expect.objectContaining({ startedAt: new Date('2026-12-04T15:15:10Z') }),
      expect.objectContaining({ subagentId: 'child-1' })
    );
    expect(processor.suppressAcpReplayForSession.has('db-session-1')).toBe(true);
  });

  it('captures a child Bash assignment after turn end and ignores replayed and duplicate output', async () => {
    const { processor, onAcpEvent } = makeProcessor();
    const calls: Promise<void>[] = [];
    vi.mocked(interceptorRegistry.notifyToolComplete).mockImplementation((event, context) => {
      calls.push(Promise.resolve(prDetectionInterceptor.onToolComplete?.(event, context)));
    });
    const tracker = new AcpNativeSessionTracker({
      onSubagentToolUpdate: (childId, update) =>
        sendChildUpdate(onAcpEvent, childId, update, new Date('2026-12-10T01:00:00.000Z')),
    });
    const send = (sessionId: string, update: Record<string, unknown>) =>
      tracker.onRawMessage({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });
    tracker.setRootSessionId('root');
    tracker.beginHistoryReplay();
    tracker.onRawRequest({ jsonrpc: '2.0', id: 42, method: 'session/load' });
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Worker' });
    const command =
      'cd ~/worktrees/feature && PR=$(gh pr create --base main --title "Change" --body-file .tmp/body.md 2>&1 | tail -1); echo "$PR"';
    for (const update of claudeBashUpdates('historical', command, PR_URL)) {
      send('child', update);
    }
    tracker.onRawMessage({ jsonrpc: '2.0', id: 42, result: {} });
    processor.setReplaySuppression('db-session-1', true);
    const updates = claudeBashUpdates('live', command, PR_URL);
    for (const update of updates.slice(0, -1)) {
      send('child', update);
    }
    processor.finishPromptTurn('db-session-1', 'end_turn');
    send('child', updates[4]);
    send('child', updates[4]);
    await Promise.all(calls);

    expect(prSnapshotService.attachToolDiscoveredPRAndRefresh).toHaveBeenCalledExactlyOnceWith(
      'workspace-1',
      '/tmp/workspace-1',
      PR_URL
    );
    expect(acpTraceLogger.log).toHaveBeenCalledWith('db-session-1', 'translated_delta', {
      provider: 'CLAUDE',
      subagentId: 'child',
      toolCallId: 'live',
      outcome: 'forwarded_to_interceptors',
    });
    expect(acpTraceLogger.log).toHaveBeenCalledWith('db-session-1', 'translated_delta', {
      provider: 'CLAUDE',
      subagentId: 'child',
      toolCallId: 'live',
      outcome: 'empty_tool_result',
    });
  });
});
