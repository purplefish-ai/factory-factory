import { describe, expect, it, vi } from 'vitest';
import { configService } from '@/backend/services/config.service';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { WorkspaceSessionSummarySchema } from '@/shared/workspace-summary';
import { buildWorkspaceSessionSummaries, canInferTurnAction } from './session-summaries';

const runtime: SessionRuntimeState = {
  phase: 'running',
  processState: 'alive',
  activity: 'WORKING',
  updatedAt: '2026-11-04T00:00:00.000Z',
};

function session(id: string) {
  return { id, name: id, workflow: 'followup', model: 'opus', status: 'RUNNING' as const };
}

it('allows inference after a reply only when no foreground prompt is active', () => {
  const work = { promptInFlight: false, activeGoals: 1, runningSubagents: 0, backgroundTasks: [] };
  expect(canInferTurnAction({ phase: 'running', work })).toBe(true);
  expect(canInferTurnAction({ phase: 'idle', work: { ...work, promptInFlight: true } })).toBe(
    false
  );
  expect(canInferTurnAction({ phase: 'running', work: { ...work, promptInFlight: true } })).toBe(
    false
  );
  expect(canInferTurnAction({ phase: 'running' })).toBe(false);
  expect(canInferTurnAction({ phase: 'error', work })).toBe(false);
  expect(canInferTurnAction({ phase: 'idle' })).toBe(true);
});

describe('buildWorkspaceSessionSummaries', () => {
  it.each([
    [false, 'task', 0, 0, true],
    [false, 'turn', 0, 0, true],
    [false, 'shell', 0, 0, false],
    [false, 'shell', 1, 0, true],
    [false, 'shell', 0, 1, true],
    [true, 'task', 1, 1, false],
  ] as const)(
    'distinguishes prompt=%s task=%s agents=%i goals=%i',
    (promptInFlight, kind, runningSubagents, activeGoals, expected) => {
      const work = {
        promptInFlight,
        backgroundTasks: [{ id: 'bg', name: 'job', kind }],
        runningSubagents,
        activeGoals,
      };
      const [row] = buildWorkspaceSessionSummaries(
        [session('chat')],
        () => ({ ...runtime, work }),
        new Map()
      );
      const parsed = WorkspaceSessionSummarySchema.parse(row);
      expect(Boolean(parsed.backgroundOnly)).toBe(expected);
      expect(parsed.backgroundTaskCount).toBe(1);
    }
  );

  const identity = { requestId: 'req-1', timestamp: '2026-11-03T23:00:00.000Z' };
  const form = {
    ...identity,
    toolName: 'AskUserQuestion',
    elicitation: 'form' as const,
  };

  it('shows completed answers when summaries are disabled and respects a saved dismissal', () => {
    const config = vi.spyOn(configService, 'getWorkspaceMetadataConfig').mockReturnValue({
      enabled: false,
      claudeModel: '',
      codexModel: '',
    });
    try {
      const row = {
        ...session('chat'),
        actionTurnId: 'turn',
        inferredAction: {
          kind: 'reply',
          text: 'Answer ready',
          sourceMessageId: 'm',
          timestamp: identity.timestamp,
        },
      };
      const [answer, done] = buildWorkspaceSessionSummaries(
        [row, { ...row, id: 'done', attentionDismissal: { turnId: 'turn', key: null } }],
        () => runtime,
        new Map()
      );
      expect(answer?.inferredAction?.text).toBe('Answer ready');
      expect(done?.inferredAction).toBeUndefined();
    } finally {
      config.mockRestore();
    }
  });

  it('hides stored actions while metadata is disabled or an explicit request is open', () => {
    const row = {
      ...session('chat'),
      inferredAction: {
        kind: 'decision',
        text: 'Approve the patch?',
        sourceMessageId: 'm',
        timestamp: identity.timestamp,
      },
    };
    const getConfig = vi.spyOn(configService, 'getWorkspaceMetadataConfig').mockReturnValueOnce({
      enabled: false,
      claudeModel: '',
      codexModel: '',
    });
    try {
      const [disabled] = buildWorkspaceSessionSummaries([row], () => runtime, new Map());
      expect(disabled?.inferredAction).toBeUndefined();
      const [pending] = buildWorkspaceSessionSummaries(
        [row],
        () => runtime,
        new Map([['chat', form]])
      );
      expect(pending?.pendingTarget?.requestId).toBe(identity.requestId);
      expect(pending?.inferredAction).toBeUndefined();
    } finally {
      getConfig.mockRestore();
    }
  });

  it('keeps async delivery and omits secret question text', () => {
    const [summary] = buildWorkspaceSessionSummaries(
      [session('chat')],
      () => runtime,
      new Map([
        [
          'chat',
          {
            ...form,
            input: {
              delivery: 'async',
              questions: [{ question: 'Private prompt?', isSecret: true }],
            },
          },
        ],
      ])
    );
    expect(WorkspaceSessionSummarySchema.parse(summary)).toMatchObject({
      sessionId: 'chat',
      activity: 'WORKING',
      pendingRequestType: 'user_question',
      pendingTarget: { ...identity, delivery: 'async', preview: null },
    });
    expect(JSON.stringify(summary)).not.toContain('Private prompt');
  });

  it('suppresses the entire preview if a later field is private', () => {
    const [summary] = buildWorkspaceSessionSummaries(
      [session('chat')],
      () => runtime,
      new Map([
        [
          'chat',
          {
            ...form,
            input: {
              questions: [
                { question: 'First field?' },
                { question: 'Private field?', _meta: { codex: { isSecret: true } } },
              ],
            },
          },
        ],
      ])
    );
    expect(summary?.pendingTarget).toEqual({ ...identity, delivery: 'blocking', preview: null });
    expect(JSON.stringify(summary)).not.toContain('field?');
  });

  it('keeps the preview valid when an emoji straddles the limit', () => {
    const prefix = 'a'.repeat(119);
    const [summary] = buildWorkspaceSessionSummaries(
      [session('chat')],
      () => runtime,
      new Map([['chat', { ...form, input: { questions: [{ question: `${prefix}📦` }] } }]])
    );
    expect(summary?.pendingTarget?.preview).toBe(prefix);
  });

  it('only exposes bounded single-line question text from a sync form', () => {
    const [summary] = buildWorkspaceSessionSummaries(
      [session('chat')],
      () => runtime,
      new Map([
        [
          'chat',
          {
            ...form,
            input: {
              delivery: 'sync',
              answers: ['private answer'],
              questions: [
                {
                  question: `  Which\n branch? ${'x'.repeat(150)}`,
                  header: 'private header',
                  options: [{ label: 'private option' }],
                },
              ],
            },
          },
        ],
      ])
    );
    expect(summary?.pendingTarget).toEqual({
      ...identity,
      delivery: 'blocking',
      preview: `Which branch? ${'x'.repeat(106)}`,
    });
    expect(JSON.stringify(summary)).not.toContain('private');
  });

  it.each([
    ['Bash', { command: 'private command' }, 'permission_request', null],
    ['ExitPlanMode', { plan: 'private proposal' }, 'plan_approval', null],
    [
      'AskUserQuestion',
      { questions: [{ question: 'Which branch?' }] },
      'user_question',
      'Which branch?',
    ],
  ] as const)('ignores untrusted async delivery from %s', (toolName, input, type, preview) => {
    const [summary] = buildWorkspaceSessionSummaries(
      [session('chat')],
      () => runtime,
      new Map([['chat', { ...identity, toolName, input: { ...input, delivery: 'async' } }]])
    );
    expect(summary?.pendingRequestType).toBe(type);
    expect(summary?.pendingTarget).toEqual({ ...identity, delivery: 'blocking', preview });
    expect(JSON.stringify(summary)).not.toContain('private');
  });

  it('reports each session’s own pending request type', () => {
    const summaries = buildWorkspaceSessionSummaries(
      [session('plan'), session('question'), session('permission'), session('free')],
      () => runtime,
      new Map([
        ['plan', { toolName: 'ExitPlanMode', input: {} }],
        [
          'question',
          {
            toolName: 'AskUserQuestion',
            input: { questions: [{ question: 'Which branch?', options: [] }] },
          },
        ],
        ['permission', { toolName: 'Bash', input: { command: 'pnpm test' } }],
        ['other-workspace-session', { toolName: 'ExitPlanMode', input: {} }],
      ])
    );

    expect(summaries.map((summary) => [summary.sessionId, summary.pendingRequestType])).toEqual([
      ['plan', 'plan_approval'],
      ['question', 'user_question'],
      ['permission', 'permission_request'],
      ['free', null],
    ]);
  });

  it('keeps runtime fields alongside the pending request', () => {
    const [summary] = buildWorkspaceSessionSummaries(
      [session('s-1')],
      () => runtime,
      new Map([['s-1', { toolName: 'ExitPlanMode', input: {} }]])
    );

    expect(summary).toMatchObject({
      sessionId: 's-1',
      runtimePhase: 'running',
      activity: 'WORKING',
      lastExit: null,
      errorMessage: null,
      pendingRequestType: 'plan_approval',
      pendingTarget: null,
    });
  });

  it('counts every running background task, shells included', () => {
    const idleWithShell: SessionRuntimeState = {
      ...runtime,
      phase: 'idle',
      activity: 'IDLE',
      work: {
        promptInFlight: false,
        backgroundTasks: [
          { id: 'shell', name: 'pnpm dev', kind: 'shell' },
          { id: 'task', name: 'Explore', kind: 'task' },
        ],
        runningSubagents: 0,
        activeGoals: 0,
      },
    };
    const [withTasks, withoutTasks] = buildWorkspaceSessionSummaries(
      [session('busy'), session('quiet')],
      (id) => (id === 'busy' ? idleWithShell : runtime),
      new Map()
    );

    expect(withTasks?.backgroundTaskCount).toBe(2);
    expect(withoutTasks).not.toHaveProperty('backgroundTaskCount');
  });
});
