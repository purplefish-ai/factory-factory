import { expect, it, vi } from 'vitest';
import { AcpClientHandler } from '@/backend/services/session/service/acp/acp-client-handler';
import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { SessionUpdate } from '@/shared/acp-protocol/sdk-types';
import { AcpEventProcessor, type AcpEventProcessorDependencies } from './acp-event-processor';

vi.mock('@/backend/services/session/service/logging/acp-trace-logger.service', () => ({
  acpTraceLogger: { log: vi.fn() },
}));
vi.mock('@/backend/services/session/service/logging/session-file-logger.service', () => ({
  sessionFileLogger: { log: vi.fn() },
}));

function createNoticeSession() {
  const domain = new SessionDomainService();
  const processor = new AcpEventProcessor({
    sessionDomainService: domain,
    runtimeManager: {
      getClient: vi.fn(),
      isSessionWorking: () => false,
      isSessionPromptInFlight: () => false,
    } as unknown as AcpEventProcessorDependencies['runtimeManager'],
    sessionPermissionService: {
      createPermissionBridge: vi.fn(),
    } as unknown as AcpEventProcessorDependencies['sessionPermissionService'],
    sessionConfigService: {} as AcpEventProcessorDependencies['sessionConfigService'],
    onToolCallTimeout: vi.fn(),
  });
  const handler = processor.createRuntimeEventHandler('notice-session');
  const update = (value: SessionUpdate, isHistoryReplay?: true) =>
    handler.onAcpEvent?.('notice-session', {
      type: 'acp_session_update',
      update: value,
      isHistoryReplay,
    });
  processor.registerSessionContext('notice-session', {
    provider: 'CODEX',
    workingDir: '/work',
    workspaceId: 'workspace',
  });
  return { domain, processor, update };
}

it('publishes live ACP notices during idle replay suppression without retaining them', () => {
  const { domain, processor, update } = createNoticeSession();
  const sessionId = 'notice-session';
  const publish = vi.spyOn(sessionEventBus, 'publishToSession');
  const notice = {
    sessionUpdate: 'notice',
    severity: '_future_severity',
    title: 'Provider is using defaults',
    description: 'The preferred integration is unavailable.',
    _meta: { internal: true },
  } satisfies SessionUpdate;
  try {
    const runtime = domain.getRuntimeSnapshot(sessionId);
    processor.setReplaySuppression(sessionId, true);
    update(notice, true);
    update({ ...notice, title: '  ' });
    update({ ...notice, description: 42 } as unknown as SessionUpdate);
    expect(publish).not.toHaveBeenCalled();

    update(notice);
    expect(publish).toHaveBeenCalledExactlyOnceWith(sessionId, {
      type: 'provider_notice',
      notice: { severity: notice.severity, title: notice.title, description: notice.description },
    });
    expect(domain.getRuntimeSnapshot(sessionId)).toEqual(runtime);
    expect(domain.getTranscriptSnapshot(sessionId)).toEqual([]);
    expect(domain.prepareLoad(sessionId, runtime).replayEvents).not.toContainEqual(
      expect.objectContaining({ type: 'provider_notice' })
    );
  } finally {
    publish.mockRestore();
  }
});

it('keeps assistant chunks together and errors advisory when a live notice arrives mid-turn', () => {
  const { domain, processor, update } = createNoticeSession();
  const sessionId = 'notice-session';
  processor.beginPromptTurn(sessionId);
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still ' } });
  const runtime = domain.getRuntimeSnapshot(sessionId);
  const publish = vi.spyOn(sessionEventBus, 'publishToSession');
  try {
    update({ sessionUpdate: 'notice', severity: 'error', title: 'Optional resource unavailable' });
    expect(publish).toHaveBeenCalledExactlyOnceWith(sessionId, {
      type: 'provider_notice',
      notice: { severity: 'error', title: 'Optional resource unavailable' },
    });
  } finally {
    publish.mockRestore();
  }
  expect(domain.getRuntimeSnapshot(sessionId)).toEqual(runtime);
  expect(processor.getActivePromptAttemptKey(sessionId)).toBeDefined();
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working.' } });
  processor.finishPromptTurn(sessionId, 'end_turn');

  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    {
      message: {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Still working.' }] },
      },
    },
  ]);
});

it('persists a structured resume warning while keeping idle transcript replay suppressed', () => {
  const { domain, processor, update } = createNoticeSession();
  processor.setReplaySuppression('notice-session', true);
  const history: SessionUpdate = {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Historical text' },
  };
  update(history);
  update({
    sessionUpdate: 'session_info_update',
    _meta: {
      jetbrains: {
        air: {
          sessionFailure: {
            id: 'resume-warning',
            revision: 1,
            severity: 'warning',
            title: 'Setting ignored',
          },
        },
      },
    },
  });
  update(history);
  processor.finishPromptTurn('notice-session');

  const messages = domain.getTranscriptSnapshot('notice-session');
  expect(messages).toHaveLength(1);
  expect(messages[0]?.message).toMatchObject({
    type: 'session_notice',
    notice: { id: 'resume-warning', revision: 1, provider: 'CODEX', title: 'Setting ignored' },
  });
});

function retry(revision: number, id = 'turn-1:error'): SessionUpdate {
  return {
    sessionUpdate: 'session_info_update',
    _meta: {
      jetbrains: {
        air: {
          sessionFailure: {
            id,
            revision,
            severity: 'warning',
            category: 'connection',
            title: `Reconnecting... ${revision}/5`,
          },
        },
      },
    },
  };
}

it('updates one reconnect entry and marks it recovered when the response resumes', () => {
  const { domain, processor, update } = createNoticeSession();
  processor.beginPromptTurn('notice-session');
  update(retry(1));
  const first = domain.getTranscriptSnapshot('notice-session')[0];
  update(retry(2));
  update(retry(1));
  expect(domain.getTranscriptSnapshot('notice-session')).toMatchObject([
    {
      id: first?.id,
      order: first?.order,
      message: { notice: { revision: 2, reconnect: 'retrying' } },
    },
  ]);
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Back online.' } });
  processor.finishPromptTurn('notice-session', 'end_turn');
  expect(domain.getTranscriptSnapshot('notice-session')).toMatchObject([
    {
      id: first?.id,
      order: first?.order,
      message: { notice: { revision: 2, reconnect: 'recovered' } },
    },
    { message: { type: 'assistant' } },
  ]);
});

it('marks a reconnect recovered when the provider only sends a plan removal', () => {
  const { domain, processor, update } = createNoticeSession();
  const sessionId = 'notice-session';
  processor.beginPromptTurn(sessionId);
  update(retry(1));
  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    { message: { notice: { reconnect: 'retrying' } } },
  ]);

  update({ sessionUpdate: 'plan_removed', planId: 'dismissed' });
  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    { message: { notice: { reconnect: 'recovered' } } },
  ]);
});

it.each(['end_turn', 'cancelled', undefined])(
  'closes an outstanding retry when the prompt ends with %s',
  (reason) => {
    const { domain, processor, update } = createNoticeSession();
    processor.beginPromptTurn('notice-session');
    update(retry(1));
    processor.finishPromptTurn('notice-session', reason);
    expect(domain.getTranscriptSnapshot('notice-session')).toMatchObject([
      { message: { notice: { reconnect: reason === 'end_turn' ? 'recovered' : 'ended' } } },
    ]);
  }
);

it('records recovery on thought output before a second disconnect in the same prompt', () => {
  const { domain, processor, update } = createNoticeSession();
  processor.beginPromptTurn('notice-session');
  update(retry(1));
  update({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Resuming work.' },
  });
  update(retry(1, 'turn-1:second-error'));
  processor.finishPromptTurn('notice-session', 'cancelled');
  const notices = domain
    .getTranscriptSnapshot('notice-session')
    .flatMap(({ message }) => (message?.type === 'session_notice' ? [message.notice] : []));
  expect(notices).toMatchObject([
    { id: 'turn-1:error', reconnect: 'recovered' },
    { id: 'turn-1:second-error', reconnect: 'ended' },
  ]);
});

it('keeps the active hook through a reconnect and publishes a failure for that hook', async () => {
  const { domain, processor } = createNoticeSession();
  const sessionId = 'notice-session';
  const { onAcpEvent } = processor.createRuntimeEventHandler(sessionId);
  const client = new AcpClientHandler(sessionId, (id, event) => onAcpEvent?.(id, event));
  const run = {
    id: 'setup',
    eventName: 'SessionStart',
    statusMessage: 'Setting up worktree',
    startedAtMs: 1_795_000_000_000,
    durationMs: null,
    status: 'running',
  };
  await client.extNotification('_factoryfactory.ai/hook/run', run);
  domain.markRunning(sessionId);
  const replay = domain.prepareLoad(sessionId, domain.getRuntimeSnapshot(sessionId));
  expect(replay.sessionRuntime.activeHook).toEqual({
    eventName: 'SessionStart',
    statusMessage: 'Setting up worktree',
    startedAtMs: 1_795_000_000_000,
  });

  await client.extNotification('_factoryfactory.ai/hook/run', {
    ...run,
    status: 'failed',
    durationMs: 135_000,
  });
  expect(domain.getRuntimeSnapshot(sessionId).activeHook).toBeUndefined();
  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    {
      message: {
        notice: { title: 'SessionStart hook failed', details: 'Setting up worktree · 2m 15s' },
      },
    },
  ]);
});

it('clears successful hooks quietly and records an interrupted hook only once', async () => {
  const { domain, processor } = createNoticeSession();
  const sessionId = 'notice-session';
  const { onAcpEvent } = processor.createRuntimeEventHandler(sessionId);
  const client = new AcpClientHandler(sessionId, (id, event) => onAcpEvent?.(id, event));
  const run = { id: 'setup', eventName: 'SessionStart', startedAtMs: Date.now() };

  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'running' });
  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'completed' });
  expect(domain.getRuntimeSnapshot(sessionId).activeHook).toBeUndefined();
  expect(domain.getTranscriptSnapshot(sessionId)).toEqual([]);

  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'running' });
  processor.finishPromptTurn(sessionId, 'cancelled');
  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'stopped' });
  expect(domain.getRuntimeSnapshot(sessionId).activeHook).toBeUndefined();
  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    { message: { notice: { title: 'SessionStart hook interrupted' } } },
  ]);
});

it('clears an unmatched PostToolUse hook on normal turn completion and reconnect', async () => {
  const { domain, processor } = createNoticeSession();
  const sessionId = 'notice-session';
  const { onAcpEvent } = processor.createRuntimeEventHandler(sessionId);
  const client = new AcpClientHandler(sessionId, (id, event) => onAcpEvent?.(id, event));
  const run = {
    id: 'post-tool',
    turnId: 'turn-1',
    eventName: 'PostToolUse',
    startedAtMs: Date.now(),
  };

  processor.beginPromptTurn(sessionId);
  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'running' });
  expect(domain.getRuntimeSnapshot(sessionId).activeHook?.eventName).toBe('PostToolUse');

  processor.finishPromptTurn(sessionId, 'end_turn');
  const replay = domain.prepareLoad(sessionId, domain.getRuntimeSnapshot(sessionId));
  expect(replay.sessionRuntime.activeHook).toBeUndefined();
  expect(domain.getTranscriptSnapshot(sessionId)).toEqual([]);

  await client.extNotification('_factoryfactory.ai/hook/run', { ...run, status: 'failed' });
  expect(domain.getRuntimeSnapshot(sessionId).activeHook).toBeUndefined();
  expect(domain.getTranscriptSnapshot(sessionId)).toMatchObject([
    { message: { notice: { title: 'PostToolUse hook failed' } } },
  ]);
});

it('expires session-scoped hook activity that outlives a normal turn', async () => {
  vi.useFakeTimers();
  try {
    const { domain, processor } = createNoticeSession();
    const sessionId = 'notice-session';
    const { onAcpEvent } = processor.createRuntimeEventHandler(sessionId);
    const client = new AcpClientHandler(sessionId, (id, event) => onAcpEvent?.(id, event));
    await client.extNotification('_factoryfactory.ai/hook/run', {
      id: 'setup',
      eventName: 'SessionStart',
      startedAtMs: Date.now(),
      status: 'running',
    });

    processor.finishPromptTurn(sessionId, 'end_turn');
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(domain.getRuntimeSnapshot(sessionId).activeHook?.eventName).toBe('SessionStart');

    vi.advanceTimersByTime(1);
    expect(domain.getRuntimeSnapshot(sessionId).activeHook).toBeUndefined();
    expect(domain.getTranscriptSnapshot(sessionId)).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('replays a hook interruption after the inactive session is cleared', async () => {
  const { domain, processor } = createNoticeSession();
  const sessionId = 'notice-session';
  const { onAcpEvent } = processor.createRuntimeEventHandler(sessionId);
  const client = new AcpClientHandler(sessionId, (id, event) => onAcpEvent?.(id, event));
  await client.extNotification('_factoryfactory.ai/hook/run', {
    id: 'setup',
    eventName: 'SessionStart',
    startedAtMs: Date.now(),
    status: 'running',
  });

  processor.clearSessionState(sessionId);
  domain.clearSession(sessionId, { preserveRejections: true });
  const replay = domain.prepareLoad(sessionId, domain.getRuntimeSnapshot(sessionId));

  expect(replay.replayEvents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'agent_message',
        data: expect.objectContaining({
          notice: expect.objectContaining({ title: 'SessionStart hook interrupted' }),
        }),
      }),
    ])
  );
});
