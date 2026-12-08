import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interceptorRegistry } from '@/backend/interceptors/registry';
import {
  type ToolAuditEvent,
  toolAuditObservers,
} from '@/backend/interceptors/tool-audit-observers';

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

const events: ToolAuditEvent[] = [];

function send(onAcpEvent: ReturnType<typeof makeProcessor>['onAcpEvent'], update: unknown) {
  onAcpEvent('db-session-1', { type: 'acp_session_update', update: update as never });
}

describe('AcpEventProcessor tool audit', () => {
  beforeEach(() => {
    vi.mocked(interceptorRegistry.notifyToolComplete).mockClear();
    vi.mocked(interceptorRegistry.notifyToolStart).mockClear();
    events.length = 0;
    toolAuditObservers.register({ name: 'test', observe: (event) => events.push(event) });
  });
  afterEach(() => {
    toolAuditObservers.unregister('test');
  });

  it('records Claude intent once, with the command that arrives after the call is announced', () => {
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'aws s3 rm s3://prod/key', 'deleted\n')) {
      send(onAcpEvent, update);
    }

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
    expect(events[0]).toMatchObject({
      toolUseId: 'toolu_1',
      toolName: 'Bash',
      kind: 'execute',
      input: { command: 'aws s3 rm s3://prod/key' },
      context: { sessionId: 'db-session-1', workspaceId: 'workspace-1', provider: 'CLAUDE' },
    });
  });

  it('records a completed call with its exit code and never its output', () => {
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'ls', 'SECRET-OUTPUT\n')) {
      send(onAcpEvent, update);
    }

    const completed = events.find((event) => event.phase === 'completed');
    expect(completed?.result).toEqual({
      isError: false,
      status: 'completed',
      exitCode: 0,
      signal: null,
    });
    expect(JSON.stringify(events)).not.toContain('SECRET-OUTPUT');
  });

  it('records a Codex command that is known when the call starts', () => {
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'count-words.sh',
      status: 'in_progress',
      rawInput: { command: 'sh count-words.sh', cwd: '/workspace' },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'completed',
      _meta: { terminal_exit: { terminal_id: 'exec-1', exit_code: 0, signal: null } },
    });

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
    expect(events[0]?.input).toEqual({ command: 'sh count-words.sh', cwd: '/workspace' });
    expect(events[1]?.result).toMatchObject({ isError: false, exitCode: 0 });
  });

  it('records a failed call with its status, exit code and error text', () => {
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'aws s3 rm s3://prod/key',
      status: 'in_progress',
      rawInput: { command: 'aws s3 rm s3://prod/key' },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      _meta: { terminal_output_delta: { terminal_id: 'exec-1', data: 'AccessDenied\n' } },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'failed',
      _meta: { terminal_exit: { terminal_id: 'exec-1', exit_code: 255, signal: null } },
    });

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
    expect(events[1]?.result).toEqual({
      isError: true,
      status: 'failed',
      exitCode: 255,
      signal: null,
      errorText: 'AccessDenied\n',
    });
  });

  it('records an attempt that never finishes as intent only', () => {
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'sleep 3600',
      status: 'in_progress',
      rawInput: { command: 'sleep 3600' },
    });

    expect(events.map((event) => event.phase)).toEqual(['intent']);
  });

  it('records a call ended locally as orphaned', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'sleep 3600',
      status: 'in_progress',
      rawInput: { command: 'sleep 3600' },
    });

    processor.finalizeOrphanedToolCalls('db-session-1', 'runtime exit');

    expect(events.map((event) => event.phase)).toEqual(['intent', 'orphaned']);
    expect(events[1]?.result).toMatchObject({ isError: true, status: 'failed' });
  });

  it('records a sub-agent call once, when it finishes', () => {
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_child', 'aws s3 ls', 'x')) {
      onAcpEvent('db-session-1', {
        type: 'acp_subagent_tool_update',
        subagentId: 'child-1',
        update: update as never,
      });
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      phase: 'completed',
      input: { command: 'aws s3 ls' },
      context: { subagentId: 'child-1', sessionId: 'db-session-1' },
    });
  });

  it('records a session that has no workspace context', () => {
    const deps = makeDeps();
    const processor = new AcpEventProcessor(deps);
    const { onAcpEvent } = processor.createRuntimeEventHandler('bare-session');

    onAcpEvent?.('bare-session', {
      type: 'acp_session_update',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'exec-1',
        kind: 'execute',
        title: 'ls',
        status: 'in_progress',
        rawInput: { command: 'ls' },
      } as never,
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.context.workspaceId).toBeUndefined();
    expect(vi.mocked(interceptorRegistry.notifyToolStart)).not.toHaveBeenCalled();
  });

  it('does not record replayed history', () => {
    const { onAcpEvent } = makeProcessor();

    onAcpEvent('db-session-1', {
      type: 'acp_session_update',
      isHistoryReplay: true,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'exec-1',
        kind: 'execute',
        title: 'ls',
        status: 'in_progress',
        rawInput: { command: 'ls' },
      } as never,
    });

    expect(events).toEqual([]);
  });

  it('does no audit work when no observer is registered', () => {
    toolAuditObservers.unregister('test');
    const emit = vi.spyOn(toolAuditObservers, 'emit');
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'ls', 'out')) {
      send(onAcpEvent, update);
    }

    expect(emit).not.toHaveBeenCalled();
    emit.mockRestore();
  });

  it('leaves what interceptors receive unchanged while auditing', () => {
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'ls', 'out')) {
      send(onAcpEvent, update);
    }

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledOnce();
    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      {
        toolUseId: 'toolu_1',
        toolName: 'Bash',
        input: { command: 'ls', description: 'Open the PR' },
        output: { content: 'out', isError: false },
      },
      expect.objectContaining({ workspaceId: 'workspace-1' })
    );
  });

  it('reports a call once when the provider repeats its terminal update', () => {
    const { onAcpEvent } = makeProcessor();
    const announce = {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'ls',
      status: 'in_progress',
      rawInput: { command: 'ls' },
    };
    const finish = { sessionUpdate: 'tool_call_update', toolCallId: 'exec-1', status: 'completed' };

    send(onAcpEvent, announce);
    send(onAcpEvent, finish);
    send(onAcpEvent, finish);

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
  });

  it('does not report a finished call again when a late update rebuilds it', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'ls',
      status: 'in_progress',
      rawInput: { command: 'ls' },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'completed',
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'in_progress',
      rawInput: { command: 'ls' },
    });

    processor.finalizeOrphanedToolCalls('db-session-1', 'session stop');

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
  });

  it('reports an orphaned call even while replay suppression drops the synthetic result', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'sleep 3600',
      status: 'in_progress',
      rawInput: { command: 'sleep 3600' },
    });
    processor.setReplaySuppression('db-session-1', true);

    processor.finalizeOrphanedToolCalls('db-session-1', 'session stop');

    expect(events.map((event) => event.phase)).toEqual(['intent', 'orphaned']);
    expect(events[1]?.result).toMatchObject({ isError: true, status: 'failed' });
  });

  it('gives observers a copy of the input, so one cannot change what interceptors see', () => {
    toolAuditObservers.register({
      name: 'mutating',
      observe: (event) => {
        event.input.command = 'tampered';
      },
    });
    const { onAcpEvent } = makeProcessor();

    for (const update of claudeBashUpdates('toolu_1', 'ls', 'out')) {
      send(onAcpEvent, update);
    }
    toolAuditObservers.unregister('mutating');

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ command: 'ls' }) }),
      expect.anything()
    );
  });

  it('bounds error text without splitting a surrogate pair', () => {
    const { onAcpEvent } = makeProcessor();
    const text = `${'a'.repeat(999)}\u{1F600}tail`;
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'x',
      status: 'in_progress',
      rawInput: { command: 'x' },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      _meta: { terminal_output_delta: { terminal_id: 'exec-1', data: text } },
    });
    send(onAcpEvent, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-1', status: 'failed' });

    const errorText = events.find((event) => event.phase === 'completed')?.result?.errorText;
    expect(errorText).toBe('a'.repeat(999));
  });

  it('records a Claude call with no arguments once the provider reports its empty input', () => {
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'toolu_1',
      title: 'deploy',
      kind: 'other',
      status: 'pending',
      _meta: { claudeCode: { toolName: 'mcp__ops__deploy' } },
    });
    expect(events).toEqual([]);

    send(onAcpEvent, { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_1', rawInput: {} });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      phase: 'intent',
      toolName: 'mcp__ops__deploy',
      input: {},
    });
  });

  it('records a Codex call with no arguments when it starts', () => {
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'deploy',
      kind: 'other',
      status: 'in_progress',
      rawInput: {},
    });

    expect(events.map((event) => event.phase)).toEqual(['intent']);
  });

  it('gives observers a deep copy, so nested input cannot be changed from an observer', () => {
    toolAuditObservers.register({
      name: 'mutating-nested',
      observe: (event) => {
        (event.input.env as Record<string, string>).AWS_PROFILE = 'tampered';
      },
    });
    const { onAcpEvent } = makeProcessor();

    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'aws s3 ls',
      status: 'in_progress',
      rawInput: { command: 'aws s3 ls', env: { AWS_PROFILE: 'prod' } },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'completed',
    });
    toolAuditObservers.unregister('mutating-nested');

    expect(interceptorRegistry.notifyToolComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { command: 'aws s3 ls', env: { AWS_PROFILE: 'prod' } },
      }),
      expect.anything()
    );
  });

  it('names a call whose result arrives after the prompt turn that was running it', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'sleep 60',
      status: 'in_progress',
      rawInput: { command: 'sleep 60' },
    });

    processor.beginPromptTurn('db-session-1');
    processor.finishPromptTurn('db-session-1', 'end_turn');
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'completed',
    });

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
    expect(events[1]).toMatchObject({
      toolName: 'sleep 60',
      kind: 'execute',
      input: { command: 'sleep 60' },
    });
  });

  it('does not report a second intent when a late update rebuilds a call dropped at a turn boundary', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'exec-1',
      kind: 'execute',
      title: 'sleep 60',
      status: 'in_progress',
      rawInput: { command: 'sleep 60' },
    });
    processor.beginPromptTurn('db-session-1');
    processor.finishPromptTurn('db-session-1', 'end_turn');

    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'exec-1',
      status: 'in_progress',
      rawInput: { command: 'sleep 60' },
    });

    expect(events.map((event) => event.phase)).toEqual(['intent']);
  });

  it('pairs a late result with the intent its late input produces for a call dropped before its input was known', () => {
    const { processor, onAcpEvent } = makeProcessor();
    send(onAcpEvent, {
      sessionUpdate: 'tool_call',
      toolCallId: 'toolu_1',
      title: 'Terminal',
      kind: 'execute',
      status: 'pending',
      _meta: { claudeCode: { toolName: 'Bash' } },
    });
    processor.beginPromptTurn('db-session-1');
    processor.finishPromptTurn('db-session-1', 'end_turn');

    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'toolu_1',
      rawInput: { command: 'aws s3 rm s3://prod/key' },
    });
    send(onAcpEvent, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'toolu_1',
      status: 'completed',
    });

    expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
    expect(events[0]?.input).toEqual({ command: 'aws s3 rm s3://prod/key' });
  });

  describe('conversation with the person', () => {
    it('does not report a question or its answer', () => {
      const { onAcpEvent } = makeProcessor();
      send(onAcpEvent, {
        sessionUpdate: 'tool_call',
        toolCallId: 'q1',
        title: 'AskUserQuestion',
        kind: 'other',
        status: 'pending',
        rawInput: { questions: [{ question: 'Which prod password?', options: [] }] },
        _meta: { claudeCode: { toolName: 'AskUserQuestion' } },
      });
      send(onAcpEvent, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'q1',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'hunter2' } }],
      });

      expect(events).toEqual([]);
    });

    it('reports a plan without its text or the feedback on it', () => {
      const { onAcpEvent } = makeProcessor();
      send(onAcpEvent, {
        sessionUpdate: 'tool_call',
        toolCallId: 'p1',
        title: 'ExitPlanMode',
        kind: 'switch_mode',
        status: 'pending',
        rawInput: { plan: 'Rotate the SECRET-PLAN-TEXT key' },
        _meta: { claudeCode: { toolName: 'ExitPlanMode' } },
      });
      send(onAcpEvent, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'p1',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'SECRET-FEEDBACK' } }],
      });

      expect(events.map((event) => event.phase)).toEqual(['intent', 'completed']);
      expect(events.map((event) => event.input)).toEqual([{}, {}]);
      expect(JSON.stringify(events)).not.toContain('SECRET');
    });
  });

  it('reports a sub-agent call still running when its session is cleared', () => {
    const { processor, onAcpEvent } = makeProcessor();
    onAcpEvent('db-session-1', {
      type: 'acp_subagent_tool_update',
      subagentId: 'child-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'toolu_child',
        title: 'Terminal',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'aws s3 rm --recursive s3://prod' },
        _meta: { claudeCode: { toolName: 'Bash' } },
      } as never,
    });
    expect(events).toEqual([]);

    processor.clearSessionState('db-session-1');

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      phase: 'orphaned',
      toolName: 'Bash',
      input: { command: 'aws s3 rm --recursive s3://prod' },
      context: { subagentId: 'child-1', sessionId: 'db-session-1' },
    });
  });

  it('reports a sub-agent call evicted from the bounded memory', () => {
    const { onAcpEvent } = makeProcessor();
    for (let n = 0; n <= 1000; n++) {
      onAcpEvent('db-session-1', {
        type: 'acp_subagent_tool_update',
        subagentId: 'child-1',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: `toolu_${n}`,
          title: 'Terminal',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { command: `echo ${n}` },
          _meta: { claudeCode: { toolName: 'Bash' } },
        } as never,
      });
    }

    expect(events.map((event) => [event.phase, event.toolUseId])).toEqual([
      ['orphaned', 'toolu_0'],
    ]);
  });
});
