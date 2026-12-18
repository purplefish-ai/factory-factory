import { describe, expect, it, vi } from 'vitest';
import { AcpNativeSessionTracker } from './acp-native-session-tracker';

function setup() {
  const changed = vi.fn();
  const onSubagentToolUpdate = vi.fn();
  const tracker = new AcpNativeSessionTracker({
    onSubagentsChanged: changed,
    onSubagentToolUpdate,
  });
  tracker.setRootSessionId('root');
  const emit = (parent: string, update: Record<string, unknown>) =>
    tracker.onRawMessage({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: parent, update },
    });
  const announce = (parent: string, child: string, fields: Record<string, unknown> = {}) =>
    emit(parent, { sessionUpdate: 'subagent_update', sessionId: child, ...fields });
  const list = () => tracker.list({ limit: 50 }).subagents;
  return { tracker, changed, announce, emit, list, onSubagentToolUpdate };
}

describe('stable ACP v1 subagents', () => {
  it('discovers nested children without an agent capability and never reparents them', () => {
    const { tracker, announce, emit, list } = setup();
    expect(tracker.isAvailable()).toBe(false);
    announce('root', 'coordinator', { title: 'Coordinator' });
    announce('coordinator', 'worker', {
      title: 'Worker',
      description: 'Checks the setup',
      state: { state: 'running' },
      capabilities: { cancel: {} },
    });
    announce('foreign', 'unowned');
    announce('root', 'worker', { title: 'Wrong parent', state: { state: 'idle' } });
    emit('worker', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Worker output' },
    });
    expect(tracker.isAvailable()).toBe(true);
    expect(list()).toMatchObject([
      { id: 'coordinator', name: 'Coordinator', status: 'unknown', createdAt: null },
      { id: 'worker', name: 'Worker', status: 'running', resultPreview: 'Worker output' },
    ]);
    expect(tracker.getBackgroundWork().runningSubagents).toBe(1);
    expect(
      tracker.resolveStopTarget({
        kind: 'subagent',
        id: 'worker',
        controlId: list()[1]!.stopControl!.controlId,
      })
    ).toEqual({ kind: 'subagent', sessionId: 'worker' });
  });

  it('handles observed state patches, including repeated work and mixed AIR frames', () => {
    const { tracker, changed, announce, emit, list } = setup();
    announce('root', 'worker', { state: { state: 'running' }, capabilities: { cancel: {} } });
    const first = list()[0]!.stopControl!;
    emit('root', {
      sessionUpdate: 'subagent_spawned',
      subagentSessionId: 'worker',
      name: 'Worker',
    });
    announce('root', 'worker', { state: { state: 'requires_action' } });
    expect(list()[0]).toMatchObject({ status: 'waiting', stopControl: first });
    expect(tracker.getBackgroundWork().runningSubagents).toBe(1);
    announce('root', 'worker', { state: { state: 'idle', stopReason: 'cancelled' } });
    emit('root', {
      sessionUpdate: 'subagent_state_update',
      subagentSessionId: 'worker',
      state: 'cancelled',
    });
    expect(list()[0]).toMatchObject({ status: 'cancelled' });
    expect(list()[0]?.stopControl).toBeUndefined();
    expect(changed.mock.calls.flat().filter((event) => event.change === 'created')).toHaveLength(1);
    expect(changed.mock.calls.flat().filter((event) => event.change === 'completed')).toHaveLength(
      1
    );
    announce('root', 'worker', { state: { state: 'running' } });
    expect(list()[0]).toMatchObject({ status: 'running', completedAt: null });
    expect(list()[0]?.stopControl?.controlId).not.toEqual(first.controlId);
    announce('root', 'worker', { state: null });
    expect(list()[0]).toMatchObject({ status: 'unknown', completedAt: null });
    expect(tracker.getBackgroundWork().runningSubagents).toBe(0);
  });

  it('keeps a child inactive without inventing a completed outcome', () => {
    const { tracker, announce, changed, list } = setup();
    announce('root', 'worker', { state: { state: 'running' }, capabilities: { cancel: {} } });
    announce('root', 'worker', { state: { state: 'idle' } });
    expect(list()[0]).toMatchObject({ status: 'idle', completedAt: null });
    expect(list()[0]?.stopControl).toBeUndefined();
    expect(changed.mock.calls.flat().some((event) => event.change === 'completed')).toBe(false);
    expect(tracker.getBackgroundWork().runningSubagents).toBe(0);
    announce('root', 'worker', { state: { state: 'running' } });
    expect(list()[0]).toMatchObject({ status: 'running' });
    expect(list()[0]?.stopControl).toBeDefined();
  });

  it('clears native observation explicitly without blocking a later AIR outcome', () => {
    const { announce, emit, list } = setup();
    emit('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'worker' });
    announce('root', 'worker', { state: { state: 'running' } });
    announce('root', 'worker', { state: null });
    expect(list()[0]).toMatchObject({ status: 'unknown', completedAt: null });
    emit('root', {
      sessionUpdate: 'subagent_state_update',
      subagentSessionId: 'worker',
      state: 'completed',
    });
    expect(list()[0]).toMatchObject({ status: 'completed', completedAt: expect.any(String) });
  });

  it('fences replayed state and cancellation against the exact successful load response', () => {
    const { tracker, announce, emit, list } = setup();
    tracker.beginHistoryReplay();
    tracker.onRawRequest({ jsonrpc: '2.0', id: 42, method: 'session/load' });
    announce('root', 'coordinator', { title: 'Coordinator' });
    announce('coordinator', 'worker', {
      state: { state: 'running' },
      capabilities: { cancel: {} },
    });
    emit('root', {
      sessionUpdate: 'session_info_update',
      _meta: { jetbrains: { air: { loadReplayEnd: true } } },
    });
    tracker.onRawMessage({ jsonrpc: '2.0', id: 41, result: {} });
    announce('coordinator', 'worker', {
      state: { state: 'requires_action' },
      capabilities: { cancel: {} },
    });
    expect(list()[1]).toMatchObject({ status: 'unknown', createdAt: null, completedAt: null });
    expect(list()[1]?.stopControl).toBeUndefined();
    tracker.onRawMessage({ jsonrpc: '2.0', id: 42, result: {} });
    announce('coordinator', 'worker', { state: { state: 'running' } });
    expect(list()[1]).toMatchObject({ status: 'running', createdAt: null });
    expect(list()[1]?.stopControl).toBeUndefined();
    announce('coordinator', 'worker', { capabilities: { cancel: {} } });
    expect(list()[1]?.stopControl).toBeDefined();
  });

  it('dispatches live native tool updates after load while completing AIR replay separately', () => {
    const { tracker, announce, emit, onSubagentToolUpdate } = setup();
    tracker.beginHistoryReplay();
    tracker.onRawRequest({ jsonrpc: '2.0', id: 42, method: 'session/load' });
    announce('root', 'native', { title: 'Native child' });
    emit('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'native' });
    emit('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'air' });
    const tool = { sessionUpdate: 'tool_call', toolCallId: 'test-tool', title: 'Check' };
    emit('native', tool);
    expect(onSubagentToolUpdate).not.toHaveBeenCalled();
    tracker.onRawMessage({ jsonrpc: '2.0', id: 42, result: {} });
    emit('native', tool);
    emit('air', tool);
    expect(onSubagentToolUpdate).toHaveBeenCalledExactlyOnceWith('native', tool);
  });

  it('holds early resume controls until success without treating the state as history', () => {
    const { tracker, announce, list } = setup();
    tracker.beginHistoryReplay();
    tracker.onRawRequest({ jsonrpc: '2.0', id: 20, method: 'session/resume' });
    announce('root', 'worker', { state: { state: 'running' }, capabilities: { cancel: {} } });
    expect(list()[0]).toMatchObject({ status: 'running', createdAt: expect.any(String) });
    expect(list()[0]?.stopControl).toBeUndefined();
    tracker.onRawMessage({ jsonrpc: '2.0', id: 20, result: {} });
    expect(list()[0]?.stopControl).toBeDefined();
  });

  it('discards associations and capabilities on a rejected load', () => {
    const { tracker, announce, list } = setup();
    tracker.beginHistoryReplay();
    tracker.onRawRequest({ jsonrpc: '2.0', id: 42, method: 'session/load' });
    announce('root', 'worker', { state: { state: 'running' }, capabilities: { cancel: {} } });
    tracker.onRawMessage({
      jsonrpc: '2.0',
      id: 42,
      error: { code: -32_002, message: 'Session unavailable' },
    });
    expect(list()).toHaveLength(0);
    expect(tracker.isAvailable()).toBe(false);
  });

  it('retains directed messages in the child transcript without creating an association', () => {
    const { tracker, announce, emit, list } = setup();
    announce('root', 'worker');
    emit('worker', {
      sessionUpdate: 'session_message',
      messageId: 'assignment',
      senderSessionId: 'unavailable-parent',
      recipientSessionId: 'worker',
      content: [{ type: 'text', text: 'Inspect the tests' }],
    });
    emit('worker', {
      sessionUpdate: 'session_message_chunk',
      messageId: 'assignment',
      content: { type: 'text', text: ' first' },
      futureField: 'preserved',
    });
    expect(list()).toHaveLength(1);
    expect(tracker.read({ subagentId: 'worker', limit: 10 }).updates).toMatchObject([
      { sessionUpdate: 'session_message', senderSessionId: 'unavailable-parent' },
      {
        sessionUpdate: 'session_message_chunk',
        content: { text: ' first' },
        futureField: 'preserved',
      },
    ]);
  });

  it('keeps late fragments with their original assignment at a one-turn page boundary', () => {
    const { tracker, announce, emit } = setup();
    announce('root', 'worker');
    const assignment = (messageId: string, text: string) =>
      emit('worker', {
        sessionUpdate: 'session_message',
        messageId,
        senderSessionId: 'root',
        recipientSessionId: 'worker',
        content: [{ type: 'text', text }],
      });
    assignment('first', 'Task 1');
    const read = () => tracker.read({ subagentId: 'worker', limit: 1 });
    const first = read();
    assignment('first', 'Task 1 continued');
    expect(read().historyRevision).toEqual(first.historyRevision);
    assignment('second', 'Task 2');
    const second = read();
    expect(second.historyRevision).not.toEqual(first.historyRevision);
    assignment('first', 'Task 1 clarified');
    emit('worker', {
      sessionUpdate: 'session_message_chunk',
      messageId: 'first',
      content: { type: 'text', text: ' with tests' },
    });
    const newest = tracker.read({ subagentId: 'worker', limit: 1 });
    expect(newest.historyRevision).not.toEqual(second.historyRevision);
    expect(newest.nextCursor).toBe(second.nextCursor);
    expect(newest.updates).toMatchObject([{ content: [{ text: 'Task 2' }] }]);
    expect(newest.nextCursor).not.toBeNull();
    expect(
      tracker.read({ subagentId: 'worker', cursor: newest.nextCursor, limit: 1 }).updates
    ).toMatchObject([
      { content: [{ text: 'Task 1' }] },
      { content: [{ text: 'Task 1 continued' }] },
      { content: [{ text: 'Task 1 clarified' }] },
      { content: { text: ' with tests' } },
    ]);
  });
});
