import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { AcpProcessHandle } from '@/backend/services/session/service/acp';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { SessionIdleActivity, type SessionIdleActivityDependencies } from './session-idle-activity';

type Work = {
  backgroundTasks: readonly { kind: string }[];
  runningSubagents: number;
  activeGoals: number;
};

function harness(
  overrides: {
    pid?: number | undefined;
    phase?: SessionRuntimeState['phase'];
    browseOnly?: boolean;
    stopping?: boolean;
    creating?: boolean;
    promptInFlight?: boolean;
    pending?: boolean;
    queueLength?: number;
    work?: Partial<Work>;
    eventOwned?: boolean;
    handle?: boolean;
    dispatchWork?: boolean;
  } = {}
) {
  let now = 1_000_000;
  const domain = Object.assign(new EventEmitter(), {
    getAllPendingRequests: () =>
      new Map(overrides.pending ? [['s-1', { toolName: 'Bash', input: {} }]] : []),
    getQueueLength: () => overrides.queueLength ?? 0,
  });
  const work: Work = {
    backgroundTasks: [],
    runningSubagents: 0,
    activeGoals: 0,
    ...overrides.work,
  };
  const handle = unsafeCoerce<AcpProcessHandle>({
    isPromptInFlight: false,
    nativeSessionTracker: {
      getControlRuntimeId: () => 'runtime',
      getBackgroundWork: () => work,
    },
  });
  const dependencies: SessionIdleActivityDependencies = {
    runtimeManager: {
      getAllActiveProcesses: () => [
        {
          sessionId: 's-1',
          pid: 'pid' in overrides ? overrides.pid : 4242,
          status: 'running',
          isRunning: true,
          isPromptInFlight: false,
          provider: 'CLAUDE',
        },
        {
          sessionId: 'exited',
          pid: 1,
          status: 'stopped',
          isRunning: false,
          isPromptInFlight: false,
          provider: 'CLAUDE',
        },
      ],
      getBrowseClient: () => (overrides.handle === false ? undefined : handle),
      isBrowseOnlySession: () => overrides.browseOnly ?? false,
      isStopInProgress: () => overrides.stopping ?? false,
      hasClientCreationOperation: () => overrides.creating ?? false,
      isSessionPromptInFlight: () => overrides.promptInFlight ?? false,
    },
    domain: unsafeCoerce<SessionIdleActivityDependencies['domain']>(domain),
    getRuntimeSnapshot: () => ({
      phase: overrides.phase ?? 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-12-08T00:00:00.000Z',
    }),
    isEventOwned: async () => overrides.eventOwned ?? false,
    now: () => now,
  };
  const activity = new SessionIdleActivity(dependencies);
  activity.attach();
  activity.configureDispatch(() => overrides.dispatchWork ?? false);
  return {
    activity,
    domain,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('SessionIdleActivity', () => {
  it('starts the clock the first time it sees a live session and reports idle time after', async () => {
    const { activity, advance } = harness();

    await expect(activity.checkLiveSessions()).resolves.toEqual([
      { sessionId: 's-1', eligible: true, idleMs: 0, browseOnly: false, pid: 4242 },
    ]);
    advance(5 * 60_000);
    await expect(activity.checkLiveSessions()).resolves.toMatchObject([
      { sessionId: 's-1', eligible: true, idleMs: 5 * 60_000 },
    ]);
  });

  it.each([
    'runtime_changed',
    'pending_request_changed',
    'user_message_committed',
    'hook_activity_changed',
  ])('restarts the clock on %s', async (event) => {
    const { activity, domain, advance } = harness();
    activity.touch('s-1');
    advance(20 * 60_000);
    domain.emit(event, { sessionId: 's-1' });
    advance(60_000);

    await expect(activity.checkLiveSessions()).resolves.toMatchObject([{ idleMs: 60_000 }]);
  });

  it('forgets a session so its clock starts again when it is next seen', async () => {
    const { activity, advance } = harness();
    activity.touch('s-1');
    advance(40 * 60_000);
    activity.forget('s-1');

    await expect(activity.checkLiveSessions()).resolves.toMatchObject([{ idleMs: 0 }]);
  });

  it.each([
    ['no_pid', { pid: undefined }],
    ['stopping', { stopping: true }],
    ['stopping', { phase: 'stopping' as const }],
    ['starting', { creating: true }],
    ['starting', { handle: false }],
    ['starting', { phase: 'starting' as const }],
    ['starting', { phase: 'loading' as const }],
    ['error', { phase: 'error' as const }],
    ['prompt_in_flight', { promptInFlight: true }],
    ['pending_request', { pending: true }],
    ['queued_messages', { queueLength: 1 }],
    ['dispatch_pending', { dispatchWork: true }],
    ['background_work', { work: { backgroundTasks: [{ kind: 'shell' }] } }],
    ['background_work', { work: { runningSubagents: 1 } }],
    ['background_work', { work: { activeGoals: 1 } }],
    ['event_owned', { eventOwned: true }],
  ] as const)('blocks suspension with %s', async (reason, overrides) => {
    const { activity } = harness(overrides);

    await expect(activity.checkLiveSessions()).resolves.toEqual([
      { sessionId: 's-1', eligible: false, reason },
    ]);
  });

  it('reports a browse-only runtime without reading its chat phase', async () => {
    const { activity } = harness({ browseOnly: true, phase: 'starting' });

    await expect(activity.checkLiveSessions()).resolves.toMatchObject([
      { sessionId: 's-1', eligible: true, browseOnly: true },
    ]);
  });

  it('checks one session again, and reports one that is gone as not running', async () => {
    const { activity } = harness({ queueLength: 1 });

    await expect(activity.checkSession('s-1')).resolves.toEqual({
      sessionId: 's-1',
      eligible: false,
      reason: 'queued_messages',
    });
    await expect(activity.checkSession('exited')).resolves.toEqual({
      sessionId: 'exited',
      eligible: false,
      reason: 'not_running',
    });
  });

  it.each([
    [{}, true],
    [{ promptInFlight: true }, false],
    [{ pending: true }, false],
    [{ queueLength: 1 }, false],
    [{ dispatchWork: true }, false],
    [{ work: { backgroundTasks: [{ kind: 'shell' }] } }, false],
    [{ stopping: true }, false],
    [{ creating: true }, false],
    [{ handle: false }, false],
  ] as const)('reports %j as quiescent right now: %s', (overrides, expected) => {
    const { activity } = harness(overrides);
    expect(activity.isQuiescentNow('s-1')).toBe(expected);
  });

  it('treats every session as busy until dispatch is bound', () => {
    const activity = new SessionIdleActivity({
      runtimeManager: {
        getAllActiveProcesses: () => [],
        getBrowseClient: () => undefined,
        isBrowseOnlySession: () => false,
        isStopInProgress: () => false,
        hasClientCreationOperation: () => false,
        isSessionPromptInFlight: () => false,
      },
      domain: unsafeCoerce<SessionIdleActivityDependencies['domain']>(new EventEmitter()),
      getRuntimeSnapshot: () => ({
        phase: 'idle',
        processState: 'alive',
        activity: 'IDLE',
        updatedAt: '2026-12-08T00:00:00.000Z',
      }),
      isEventOwned: async () => false,
    });
    expect(activity.isQuiescentNow('s-1')).toBe(false);
  });

  it('stops scanning once its run is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { activity } = harness();

    await expect(activity.checkLiveSessions(controller.signal)).resolves.toEqual([]);
  });
});
