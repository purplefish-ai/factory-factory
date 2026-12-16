import { afterEach, expect, it, vi } from 'vitest';
import { jobRunner } from '@/backend/services/job-runner.service';
import {
  createAgentRuntimeLifecycle as createAgentRuntime,
  resolveAgentExecutionConfig,
} from './agent-runtime.orchestrator';

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/backend/services/logger.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/backend/services/logger.service')>()),
  createLogger: () => mockLogger,
}));

afterEach(async () => {
  mockLogger.warn.mockClear();
  await jobRunner.stopAll();
  jobRunner.reset();
  vi.useRealTimers();
});
it('renews independently of stalled evaluation and closes admission before draining owned tasks', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  let release!: () => void;
  const evaluation = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = createAgentRuntime(
    { pollCycle: async () => undefined },
    {
      maintainQueue: async () => undefined,
      evaluatePendingEvents: async (signal) => {
        signal.addEventListener('abort', release, { once: true });
        await evaluation;
      },
      claimNextRun: async () => ({ status: 'DEFERRED', reason: 'EMPTY' }),
    },
    {
      maintain: () => {
        calls.push('renew');
        return Promise.resolve();
      },
      closeAdmission: () => {
        calls.push('close');
      },
      stop: () => {
        calls.push('drain');
        return Promise.resolve();
      },
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(calls.filter((call) => call === 'renew')).toHaveLength(4);
  await runtime.stop();
  expect(calls.slice(-2)).toEqual(['close', 'drain']);
});
it('aborts and drains intake on stop, then restarts with a fresh signal', async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const runtime = createAgentRuntime({
    pollCycle: async (signal) => {
      signals.push(signal);
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  runtime.start();
  expect(signals).toHaveLength(1);
  await runtime.stop();
  expect(signals[0]?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(signals).toHaveLength(1);
  runtime.start();
  expect(signals).toHaveLength(2);
  expect(signals[1]?.aborted).toBe(false);
  await runtime.stop();
});

it('paces completed source polls at sixty seconds without overlap', async () => {
  vi.useFakeTimers();
  const pollCycle = vi.fn(async () => undefined);
  const runtime = createAgentRuntime({ pollCycle });
  runtime.start();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(pollCycle).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(pollCycle).toHaveBeenCalledTimes(2);
  await runtime.stop();
});

it('completes pending activations after each source poll in the same job', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const runtime = createAgentRuntime(
    {
      pollCycle: () => {
        calls.push('poll');
        return Promise.resolve();
      },
    },
    undefined,
    undefined,
    {
      completePending: () => {
        calls.push('activate');
        return Promise.resolve();
      },
      completeSlackPending: () => {
        calls.push('slack');
        return Promise.resolve(0);
      },
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toEqual(['poll', 'activate', 'poll', 'activate']);
  await runtime.stop();
});

it('completes Slack activations before each evaluation pass, so held messages evaluate in the same pass', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const activated = [1, 0];
  const runtime = createAgentRuntime(
    { pollCycle: async () => undefined },
    {
      maintainQueue: async () => undefined,
      evaluatePendingEvents: () => {
        calls.push('evaluate');
        return Promise.resolve();
      },
      restartRotation: () => {
        calls.push('restart');
      },
      claimNextRun: async () => ({ status: 'DEFERRED', reason: 'EMPTY' }),
    },
    undefined,
    {
      completePending: async () => undefined,
      completeSlackPending: () => {
        calls.push('slack');
        return Promise.resolve(activated.shift() ?? 0);
      },
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(5000);
  // Only a pass that activated a trigger restarts the rotation before evaluating.
  expect(calls).toEqual(['slack', 'restart', 'evaluate', 'slack', 'evaluate']);
  await runtime.stop();
});

it('runs evaluation and maintenance every five seconds without claiming when no launcher is wired', async () => {
  vi.useFakeTimers();
  const evaluations: number[] = [];
  const maintenance: number[] = [];
  const startedAt = Date.now();
  const claimNextRun = vi.fn(async () => ({
    status: 'DEFERRED' as const,
    reason: 'EMPTY' as const,
  }));
  const runtime = createAgentRuntime(
    { pollCycle: async () => undefined },
    {
      evaluatePendingEvents: () => {
        evaluations.push(Date.now());
        return Promise.resolve();
      },
      maintainQueue: () => {
        maintenance.push(Date.now());
        return Promise.resolve();
      },
      claimNextRun,
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(evaluations).toEqual([startedAt, startedAt + 5000, startedAt + 10_000]);
  expect(maintenance).toEqual([startedAt, startedAt + 5000, startedAt + 10_000]);
  await runtime.stop();
  expect(claimNextRun).not.toHaveBeenCalled();
});
it('hands a committed claim to its consumer and drains it during shutdown', async () => {
  vi.useFakeTimers();
  let received = false;
  let finished = false;
  let release = () => {
    /* assigned when the consumer starts */
  };
  const runtime = createAgentRuntime(
    { pollCycle: async () => undefined },
    {
      evaluatePendingEvents: async () => undefined,
      maintainQueue: async () => undefined,
      claimNextRun: async () => ({
        status: 'CLAIMED',
        runId: 'run',
        workerGeneration: 1,
        attemptGeneration: 1,
        reservedWorkspaceId: 'workspace',
        reservedSessionId: 'session',
        initialMessageId: 'message',
      }),
      consumeClaim: async (claim) => {
        expect(claim.runId).toBe('run');
        received = true;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        finished = true;
      },
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(received).toBe(true);
  let stopped = false;
  const stopping = runtime.stop().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toBe(false);
  expect(finished).toBe(false);
  release();
  await stopping;
  expect(finished).toBe(true);
});

it('uses the existing evaluation maintenance lifetime for pruning and drains its live shutdown signal', async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const runtime = createAgentRuntime(
    { pollCycle: async () => undefined },
    {
      maintainQueue: () => {
        calls.push('queue');
        return Promise.resolve();
      },
      pruneExpired: async (signal) => {
        calls.push('retention');
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              calls.push('prune-aborted');
              resolve();
            },
            { once: true }
          );
        });
      },
      evaluatePendingEvents: () => {
        calls.push('evaluation');
        return Promise.resolve();
      },
      claimNextRun: async () => ({ status: 'DEFERRED', reason: 'EMPTY' }),
    }
  );
  runtime.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toEqual(['queue', 'retention']);
  await runtime.stop();
  expect(calls).toEqual(['queue', 'retention', 'prune-aborted']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toHaveLength(3);
});

it.each([false, true])(
  'retention failure preserves evaluation/claim progress and shutdown (aborted: %s)',
  async (aborted) => {
    vi.useFakeTimers();
    const calls: string[] = [];
    let entered!: () => void;
    const began = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let fail!: () => void;
    let retainedSignal: AbortSignal | undefined;
    const runtime = createAgentRuntime(
      { pollCycle: async () => undefined },
      {
        maintainQueue: async () => undefined,
        pruneExpired: (signal) => {
          retainedSignal = signal;
          calls.push('retention');
          entered();
          return new Promise<never>((_resolve, reject) => {
            fail = () => reject(new Error('secret provider/database diagnostic'));
          });
        },
        evaluatePendingEvents: () => {
          calls.push('evaluation');
          return Promise.resolve();
        },
        claimNextRun: () => {
          calls.push('claim');
          return Promise.resolve({ status: 'DEFERRED', reason: 'EMPTY' });
        },
        consumeClaim: async () => undefined,
      }
    );
    runtime.start();
    // Use the real job lifetime for shutdown, rather than a caller-owned flag.
    await began;
    if (aborted) {
      const stopping = runtime.stop();
      fail();
      await stopping;
    } else {
      fail();
      await vi.advanceTimersByTimeAsync(0);
      await runtime.stop();
    }
    expect(retainedSignal?.aborted).toBe(true);
    expect(calls).toEqual(aborted ? ['retention'] : ['retention', 'evaluation', 'claim']);
    // The failure is logged by reason only, never with the provider's message,
    // and not at all once the run's signal has aborted.
    expect(mockLogger.warn.mock.calls).toEqual(
      aborted
        ? []
        : [
            [
              'Agent ledger retention failed; evaluation will continue.',
              { reason: 'RETENTION_FAILED' },
            ],
          ]
    );
  }
);

it.each([false, true])(
  'isolates batch failures from run claims unless stopping (shutdown %s)',
  async (shutdown) => {
    vi.useFakeTimers();
    const claimNextRun = vi.fn(async () => ({ status: 'DEFERRED', reason: 'EMPTY' }) as const);
    const evaluateDueBatches = vi.fn(async (signal: AbortSignal) => {
      if (shutdown) {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        );
      }
      throw new Error('private batch data');
    });
    const runtime = createAgentRuntime(
      { pollCycle: async () => undefined },
      {
        maintainQueue: async () => undefined,
        evaluatePendingEvents: async () => undefined,
        evaluateDueBatches,
        claimNextRun,
        consumeClaim: async () => undefined,
      }
    );
    runtime.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluateDueBatches).toHaveBeenCalledOnce();
    await runtime.stop();
    expect(claimNextRun).toHaveBeenCalledTimes(shutdown ? 0 : 1);
    expect(mockLogger.warn.mock.calls).toEqual(
      shutdown
        ? []
        : [
            [
              'Agent batch evaluation failed. Run claims will continue.',
              { reason: 'BATCH_EVALUATION_FAILED' },
            ],
          ]
    );
  }
);

it('leaves an absent inherited effort absent instead of pinning the native default', async () => {
  const services = {
    sessionProviderResolverService: {
      resolveDefaultsForWorkspaceCreation: () =>
        Promise.resolve({ provider: 'CLAUDE' as const, model: 'sonnet' }),
    },
    userSettingsQueryService: {
      get: () =>
        Promise.resolve({ defaultClaudeReasoningEffort: null, defaultCodexReasoningEffort: null }),
    },
    sessionConfigService: {
      getLaunchOptions: () =>
        Promise.resolve({
          provider: 'CLAUDE' as const,
          model: 'claude-sonnet',
          reasoning: { options: [{ value: 'low', label: 'Low' }], defaultValue: 'low' },
          planMode: { supported: false, selected: false },
        }),
    },
  };
  expect(await resolveAgentExecutionConfig(services, { version: 1 })).toEqual({
    version: 1,
    provider: 'CLAUDE',
    model: 'sonnet',
  });
});
