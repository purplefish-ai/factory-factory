import { describe, expect, it } from 'vitest';
import type { WebSocketMessage } from '@/lib/chat-protocol';
import { parseChatServerMessage } from '@/shared/acp-protocol/protocol/chat-server-message-schema';
import type { AcpIdentifiedPlan } from '@/shared/acp-protocol/task-plan';
import { createInitialSessionRuntimeState } from '@/shared/session-runtime';
import { chatReducer, createActionFromWebSocketMessage, createInitialChatState } from './reducer';

describe('task snapshot hydration', () => {
  it.each([
    { label: 'a snapshot without tasks', taskPlan: undefined, expected: null },
    { label: 'an explicit absence of tasks', taskPlan: null, expected: null },
    {
      label: 'an empty task list',
      taskPlan: { type: 'acp_plan' as const, entries: [] },
      expected: [],
    },
    {
      label: 'the current task list',
      taskPlan: {
        type: 'acp_plan' as const,
        entries: [
          { content: 'Current work', status: 'in_progress' as const, priority: 'high' as const },
        ],
      },
      expected: [{ content: 'Current work', status: 'in_progress', priority: 'high' }],
    },
  ])('replaces stale task state with $label', ({ taskPlan, expected }) => {
    const state = createInitialChatState({
      acpPlan: {
        entries: [{ content: 'Old work', status: 'pending', priority: 'low' }],
        updatedAt: 'old',
      },
    });
    const message: WebSocketMessage = {
      type: 'session_snapshot',
      messages: [],
      queuedMessages: [],
      sessionRuntime: createInitialSessionRuntimeState(),
      taskPlan,
    };
    const action = createActionFromWebSocketMessage(message);
    expect(action).not.toBeNull();
    const next = action ? chatReducer(state, action) : state;
    expect(next.acpPlan?.entries ?? null).toEqual(expected);
  });
});

it('applies identified plan replacements and removes only the named plan across replay and switch', () => {
  const sessionRuntime = createInitialSessionRuntimeState();
  const oldPlan = { type: 'markdown', planId: 'same', content: '# Older' } as const;
  const otherPlan = { type: 'markdown', planId: 'other', content: '# Keep' } as const;
  const updatedPlan: AcpIdentifiedPlan = { type: 'items', planId: 'same', entries: [] };
  const initial = createInitialChatState({
    acpPlans: { plans: [{ ...oldPlan, planId: 'stale' }], supersedesLegacyChecklist: false },
  });
  const replayed = chatReducer(initial, {
    type: 'SESSION_REPLAY_BATCH',
    payload: {
      replayEvents: [
        { type: 'session_runtime_snapshot', sessionRuntime },
        {
          type: 'acp_plan_snapshot',
          acpPlans: { plans: [oldPlan, otherPlan], supersedesLegacyChecklist: false },
        },
      ],
    },
  });
  const dispatch = (state: typeof replayed, message: WebSocketMessage) => {
    const parsed = parseChatServerMessage(message);
    expect(parsed.success).toBe(true);
    if (!parsed.success) {
      return state;
    }
    const frame = parsed.message;
    const action = createActionFromWebSocketMessage(
      frame.type === 'session_delta' ? frame.data : frame
    );
    expect(action).not.toBeNull();
    return action ? chatReducer(state, action) : state;
  };
  const updated = dispatch(replayed, {
    type: 'session_delta',
    data: {
      type: 'acp_plan_operation',
      operation: { sessionUpdate: 'plan_update', plan: updatedPlan },
    },
  });
  expect(updated.acpPlans).toEqual({
    plans: [updatedPlan, otherPlan],
    supersedesLegacyChecklist: true,
  });
  const removed = dispatch(updated, {
    type: 'session_delta',
    data: {
      type: 'acp_plan_operation',
      operation: { sessionUpdate: 'plan_removed', planId: 'same' },
    },
  });
  expect(removed.acpPlans).toEqual({ plans: [otherPlan], supersedesLegacyChecklist: true });
  expect(chatReducer(removed, { type: 'RESET_FOR_SESSION_SWITCH' }).acpPlans).toBeNull();
  expect(
    dispatch(removed, {
      type: 'session_snapshot',
      messages: [],
      queuedMessages: [],
      sessionRuntime,
    }).acpPlans
  ).toBeNull();
});

it('keeps stale fallback hidden during hydration and accepts a newly reported legacy checklist', () => {
  const legacy = {
    entries: [{ content: 'Old task', status: 'pending', priority: 'medium' }],
  } as const;
  const legacyEvent = {
    type: 'task_notification' as const,
    message: JSON.stringify({ type: 'acp_plan', entries: legacy.entries }),
  };
  const planSnapshot = {
    type: 'acp_plan_snapshot' as const,
    acpPlans: {
      plans: [{ type: 'markdown' as const, planId: 'notes', content: '# Keep visible' }],
      supersedesLegacyChecklist: true,
    },
  };
  const replayed = chatReducer(createInitialChatState(), {
    type: 'SESSION_REPLAY_BATCH',
    payload: { replayEvents: [legacyEvent, planSnapshot] },
  });
  expect(replayed.acpPlans?.supersedesLegacyChecklist).toBe(true);
  const next = chatReducer(replayed, {
    type: 'ACP_PLAN_UPDATE',
    payload: { entries: [{ content: 'New task', status: 'pending', priority: 'low' }] },
  });
  expect(next.acpPlans).toEqual({ ...planSnapshot.acpPlans, supersedesLegacyChecklist: false });
  expect(next.acpPlan?.entries[0]?.content).toBe('New task');

  const withItems = chatReducer(next, {
    type: 'ACP_PLAN_OPERATION',
    payload: {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'active', entries: [] },
    },
  });
  const stillNative = chatReducer(withItems, { type: 'ACP_PLAN_UPDATE', payload: { entries: [] } });
  expect(stillNative.acpPlans?.supersedesLegacyChecklist).toBe(true);
});
