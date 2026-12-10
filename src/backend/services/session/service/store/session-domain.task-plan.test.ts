import { afterEach, expect, it, vi } from 'vitest';
import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import type { AcpIdentifiedPlan } from '@/shared/acp-protocol/task-plan';
import { sessionDomainService } from './session-domain.service';

afterEach(() => {
  sessionDomainService.clearAllSessions();
  vi.restoreAllMocks();
});

it('includes current tasks in snapshots and clears tasks when provider history resets', () => {
  const publish = vi.spyOn(sessionEventBus, 'publishToSession').mockImplementation(() => undefined);
  const taskPlan = {
    type: 'acp_plan',
    entries: [{ content: 'Current work', status: 'in_progress', priority: 'high' }],
  };
  sessionDomainService.emitDelta('codex', {
    type: 'task_notification',
    message: JSON.stringify(taskPlan),
  });
  sessionDomainService.enqueue('codex', {
    id: 'queued',
    text: 'Next message',
    timestamp: '2026-10-30T00:00:00Z',
    settings: {
      selectedModel: null,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled: false,
    },
  });
  // Queue changes publish a queue delta; the client keeps its task plan.
  expect(publish).not.toHaveBeenCalledWith(
    'codex',
    expect.objectContaining({ type: 'session_snapshot' })
  );
  sessionDomainService.emitSessionSnapshot('codex');
  expect(publish).toHaveBeenCalledWith(
    'codex',
    expect.objectContaining({ type: 'session_snapshot', taskPlan })
  );
  publish.mockClear();
  sessionDomainService.resetProviderHistory('codex', 'replacement-provider-session');
  expect(publish).toHaveBeenCalledWith(
    'codex',
    expect.objectContaining({ type: 'session_snapshot', taskPlan: null })
  );
});

it('replays the latest task snapshot per session, including an explicit clear', () => {
  const entries = [{ content: 'Ship the change', status: 'in_progress', priority: 'high' }];
  const update = {
    type: 'task_notification' as const,
    message: JSON.stringify({ type: 'acp_plan', entries }),
  };
  sessionDomainService.emitDelta('codex', update);
  sessionDomainService.emitDelta('claude', update);
  const load = (id: string) =>
    sessionDomainService
      .prepareLoad(id, {
        phase: 'idle',
        processState: 'alive',
        activity: 'IDLE',
        updatedAt: '2026-10-30T00:00:00Z',
      })
      .replayEvents.filter((event) => event.type === 'task_notification');
  expect(load('codex')).toEqual([update]);
  const clear = {
    type: 'task_notification' as const,
    message: JSON.stringify({ type: 'acp_plan', entries: [] }),
  };
  sessionDomainService.emitDelta('codex', clear);
  expect(load('codex')).toEqual([clear]);
  expect(load('claude')).toEqual([update]);
  sessionDomainService.emitDelta('claude', {
    type: 'task_notification',
    message: 'Subagent finished',
  });
  sessionDomainService.emitDelta('claude', {
    type: 'task_notification',
    message: JSON.stringify({ type: 'acp_plan', entries: [{ content: {} }] }),
  });
  expect(load('claude')).toEqual([update]);
});

it('replays identified plans per session and retains checklist removal across refresh', () => {
  const first: AcpIdentifiedPlan = {
    type: 'items',
    planId: 'steps',
    entries: [{ content: 'Verify', status: 'pending', priority: 'medium' }],
  };
  const second: AcpIdentifiedPlan = {
    type: 'markdown',
    planId: 'document',
    content: '## Implementation',
  };
  const upsert = (sid: string, plan: AcpIdentifiedPlan) =>
    sessionDomainService.emitDelta(sid, {
      type: 'acp_plan_operation',
      operation: { sessionUpdate: 'plan_update', plan },
    });
  const remove = (sid: string, planId: string) =>
    sessionDomainService.emitDelta(sid, {
      type: 'acp_plan_operation',
      operation: { sessionUpdate: 'plan_removed', planId },
    });
  const load = (sid: string) =>
    sessionDomainService
      .prepareLoad(sid, {
        phase: 'idle',
        processState: 'alive',
        activity: 'IDLE',
        updatedAt: '2026-10-30T00:00:00Z',
      })
      .replayEvents.find((event) => event.type === 'acp_plan_snapshot');
  upsert('one', first);
  upsert('one', second);
  upsert('two', second);
  remove('one', 'unknown');
  expect(load('one')).toEqual({
    type: 'acp_plan_snapshot',
    acpPlans: { plans: [first, second], supersedesLegacyChecklist: true },
  });
  remove('one', 'steps');
  expect(load('one')).toEqual({
    type: 'acp_plan_snapshot',
    acpPlans: { plans: [second], supersedesLegacyChecklist: true },
  });
  expect(load('two')).toEqual({
    type: 'acp_plan_snapshot',
    acpPlans: { plans: [second], supersedesLegacyChecklist: false },
  });
  sessionDomainService.resetProviderHistory('one', 'replacement');
  expect(load('one')).toBeUndefined();
  sessionDomainService.clearSession('two');
  expect(load('two')).toBeUndefined();
});

it('keeps the last accepted plans when a valid replacement would exceed the session budget', () => {
  const publish = vi.spyOn(sessionEventBus, 'publishToSession').mockImplementation(() => undefined);
  const sid = 'bounded-plans';
  const first = { type: 'markdown', planId: 'first', content: 'a'.repeat(60 * 1024) } as const;
  const second = { type: 'markdown', planId: 'second', content: '# Keep' } as const;
  const larger = { ...second, content: 'b'.repeat(40 * 1024) };
  for (const plan of [first, second]) {
    sessionDomainService.emitDelta(sid, {
      type: 'acp_plan_operation',
      operation: { sessionUpdate: 'plan_update', plan },
    });
  }
  publish.mockClear();
  sessionDomainService.emitDelta(sid, {
    type: 'acp_plan_operation',
    operation: { sessionUpdate: 'plan_update', plan: larger },
  });
  expect(publish).not.toHaveBeenCalled();
  const load = () =>
    sessionDomainService
      .prepareLoad(sid, sessionDomainService.getRuntimeSnapshot(sid))
      .replayEvents.find((event) => event.type === 'acp_plan_snapshot');
  expect(load()).toMatchObject({ acpPlans: { plans: [first, second] } });

  sessionDomainService.emitDelta(sid, {
    type: 'acp_plan_operation',
    operation: { sessionUpdate: 'plan_removed', planId: first.planId },
  });
  sessionDomainService.emitDelta(sid, {
    type: 'acp_plan_operation',
    operation: { sessionUpdate: 'plan_update', plan: larger },
  });
  expect(load()).toMatchObject({ acpPlans: { plans: [larger] } });
});

it('replays the authoritative fallback decision after legacy checklist state', () => {
  const sid = 'mixed-plans';
  const legacy = {
    type: 'task_notification' as const,
    message: JSON.stringify({ type: 'acp_plan', entries: [] }),
  };
  sessionDomainService.emitDelta(sid, legacy);
  sessionDomainService.emitDelta(sid, {
    type: 'acp_plan_operation',
    operation: {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'native', entries: [] },
    },
  });
  sessionDomainService.emitDelta(sid, {
    type: 'acp_plan_operation',
    operation: { sessionUpdate: 'plan_removed', planId: 'native' },
  });
  const load = () =>
    sessionDomainService
      .prepareLoad(sid, sessionDomainService.getRuntimeSnapshot(sid))
      .replayEvents.filter(
        (event) => event.type === 'acp_plan_snapshot' || event.type === 'task_notification'
      );
  expect(load()).toEqual([
    legacy,
    { type: 'acp_plan_snapshot', acpPlans: { plans: [], supersedesLegacyChecklist: true } },
  ]);
  sessionDomainService.emitDelta(sid, legacy);
  expect(load()).toEqual([
    legacy,
    { type: 'acp_plan_snapshot', acpPlans: { plans: [], supersedesLegacyChecklist: false } },
  ]);
});
