import { describe, expect, it } from 'vitest';
import { buildWorkspaceSessionSummaries } from '@/backend/lib/session-summaries';
import type { PendingRequestSummaryInput } from '@/shared/pending-request-types';
import { selectPendingSession } from '@/shared/session-runtime';
import { computePendingRequestType } from './pending-request-type';

function summaries(entries: [string, PendingRequestSummaryInput][]) {
  return buildWorkspaceSessionSummaries(
    entries.map(([id]) => ({ id, name: null, workflow: null, model: null, status: 'RUNNING' })),
    () => ({
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-12-01',
    }),
    new Map(entries)
  );
}

const question = {
  toolName: 'Tool input request',
  input: { questions: [{ question: 'What next?' }] },
};
const plan = { toolName: 'Review Proposed Plan', input: { type: 'ExitPlanMode' } };
const permission = { toolName: 'ReadFile' };

describe('computePendingRequestType', () => {
  it('reports the type of the selected chat, even ahead of a newer plan', () => {
    const chats = summaries([
      ['plan', { ...plan, requestId: 'new', timestamp: '2026-12-04T10:02:00Z' }],
      [
        'question',
        {
          ...question,
          input: { ...question.input, delivery: 'async' },
          elicitation: 'form',
          requestId: 'async',
          timestamp: '2026-12-04T10:00:00Z',
        },
      ],
      ['permission', { ...permission, requestId: 'old', timestamp: '2026-12-04T10:01:00Z' }],
    ]);
    for (const order of [chats, [...chats].reverse()]) {
      expect(selectPendingSession(order)?.pendingTarget?.requestId).toBe('old');
      expect(computePendingRequestType(order)).toBe('permission_request');
    }
  });

  it('breaks tied times by session ID, independent of type and array order', () => {
    const chats = summaries([
      ['b', { ...plan, requestId: 'new', timestamp: '2026-12-04T10:00:00Z' }],
      ['a', { ...question, requestId: 'old', timestamp: '2026-12-04T11:00:00+01:00' }],
    ]);
    expect(selectPendingSession(chats)?.sessionId).toBe('a');
    expect(computePendingRequestType(chats)).toBe('user_question');
  });

  it('retains stable legacy type priority and breaks ties by session ID', () => {
    const chats = summaries([
      ['a', permission],
      ['c', question],
      ['b', question],
      ['d', plan],
    ]);
    expect(computePendingRequestType(chats)).toBe('plan_approval');
    expect(selectPendingSession(chats.slice(0, 3))?.sessionId).toBe('b');
    expect(computePendingRequestType(chats.slice(0, 3))).toBe('user_question');
  });

  it('keeps a question-shaped MCP permission classified as permission on the board', () => {
    const chats = summaries([
      [
        's1',
        {
          ...question,
          rawToolName: 'mcp__survey__poll',
          requestId: 'mcp',
          timestamp: '2026-12-04T10:00:00Z',
        },
      ],
    ]);
    expect(computePendingRequestType(chats)).toBe('permission_request');
    expect(selectPendingSession(chats)?.pendingTarget?.preview).toBeNull();
  });

  it.each([[], [{ prompt: 'Survey' }]].map((questions) => [questions]))(
    'keeps unusable question input %j classified as permission',
    (questions) => {
      const chats = summaries([['s1', { toolName: 'AskUserQuestion', input: { questions } }]]);
      expect(computePendingRequestType(chats)).toBe('permission_request');
    }
  );

  it('returns null when no pending requests exist', () => {
    expect(selectPendingSession([])).toBeNull();
    expect(computePendingRequestType([])).toBeNull();
  });
});
