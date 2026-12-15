import { describe, expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import {
  createShutdownPlan,
  runShutdownPlan,
  type ShutdownFailure,
  type ShutdownGraph,
  type ShutdownPlan,
} from './application-shutdown';

const graph = unsafeCoerce<ShutdownGraph>({ services: {}, lifecycle: {} });

describe('createShutdownPlan', () => {
  it('waits on every job drain before the database disconnects', () => {
    const { jobs, steps } = createShutdownPlan(graph);
    const database = steps.findIndex((step) => step.name === 'database');
    expect(database).toBe(steps.length - 1);
    const awaited = steps.slice(0, database).flatMap((step) => step.after ?? []);
    expect(new Set(awaited)).toEqual(new Set(jobs.map((job) => job.name)));
  });

  it('keeps sessions before accounts and drains before their dependants', () => {
    const names = createShutdownPlan(graph).steps.map((step) => step.name);
    expect(names.indexOf('agent-runtime')).toBe(0);
    expect(names.indexOf('workspace-metadata')).toBeLessThan(names.indexOf('transports'));
    expect(names.indexOf('transports')).toBeLessThan(names.indexOf('sessions'));
    expect(names.indexOf('sessions')).toBeLessThan(names.indexOf('codex-accounts'));
    // Stopping all clients can arm queue retries that per-session stops would clear.
    expect(names.indexOf('session-dispatch')).toBe(names.indexOf('sessions') + 1);
    // Closing chat sockets retains idle stores; nothing may stay retained afterwards.
    expect(names.indexOf('transports')).toBeLessThan(names.indexOf('session-stores'));
    expect(names.indexOf('session-stores')).toBeLessThan(names.indexOf('database'));
    expect(names.indexOf('event-collector')).toBeLessThan(names.indexOf('workspace-git-state'));
    // Jobs stop, then the Done entries their teardown queued are written, then SQLite closes.
    expect(names.indexOf('job-runner')).toBe(names.indexOf('done-entries') - 1);
    expect(names.indexOf('done-entries')).toBe(names.indexOf('database') - 1);
  });

  it('disposes widgets after stopping clients and before clearing session stores', async () => {
    const dispose = vi.fn();
    const { steps } = createShutdownPlan(
      unsafeCoerce<ShutdownGraph>({ services: { widgetSpike: { dispose } } })
    );
    const names = steps.map((step) => step.name);
    const widgetStep = names.indexOf('widget-spike');
    expect(widgetStep).toBeGreaterThan(names.indexOf('sessions'));
    expect(widgetStep).toBeLessThan(names.indexOf('session-stores'));
    await steps[widgetStep]?.stop();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('clears retained session stores in their own step', async () => {
    const stopStoreRetention = vi.fn();
    const plan = createShutdownPlan(
      unsafeCoerce<ShutdownGraph>({ services: { sessionDomainService: { stopStoreRetention } } })
    );
    await plan.steps.find((step) => step.name === 'session-stores')?.stop();
    expect(stopStoreRetention).toHaveBeenCalledOnce();
  });

  it('drains Slack follow-ups after stopping sessions and before closing the database', async () => {
    const drain = vi.fn().mockResolvedValue(undefined);
    const { steps } = createShutdownPlan(
      unsafeCoerce<ShutdownGraph>({ services: { slackFollowupDispatch: { drain } } })
    );
    const names = steps.map((step) => step.name);
    const slack = names.indexOf('slack-followup-dispatch');
    expect(slack).toBeGreaterThan(names.indexOf('sessions'));
    expect(slack).toBeLessThan(names.indexOf('database'));
    await steps[slack]?.stop();
    expect(drain).toHaveBeenCalledOnce();
  });

  it('drains Done entry writes after every other step and before closing the database', async () => {
    const drain = vi.fn().mockResolvedValue(undefined);
    const { steps } = createShutdownPlan(
      unsafeCoerce<ShutdownGraph>({ services: { doneEntryWriter: { drain } } })
    );
    const names = steps.map((step) => step.name);
    expect(names.at(-2)).toBe('done-entries');
    await steps.find((step) => step.name === 'done-entries')?.stop();
    expect(drain).toHaveBeenCalledOnce();
  });

  it('holds teardown of what archive recovery uses until its run has drained', () => {
    const { steps } = createShutdownPlan(graph);
    const serverWork = steps.findIndex((step) => step.name === 'server-work');
    expect(steps[serverWork]?.after).toContain('archive-recovery');
    for (const dependency of ['interceptors', 'sessions', 'terminals', 'run-scripts']) {
      expect(steps.findIndex((step) => step.name === dependency)).toBeGreaterThan(serverWork);
    }
  });

  it('holds account teardown until discovery that reads account context has drained', () => {
    const accounts = createShutdownPlan(graph).steps.find((step) => step.name === 'codex-accounts');
    expect(accounts?.after).toEqual(
      expect.arrayContaining(['session-launch-options', 'codex-model-catalog'])
    );
  });
});

describe('runShutdownPlan', () => {
  it('signals every job before the first step and holds a step until its drains settle', async () => {
    const calls: string[] = [];
    const drain = deferred<undefined>();
    const plan: ShutdownPlan = {
      jobs: [
        { name: 'a', stop: () => void calls.push('job a') },
        {
          name: 'b',
          stop: () => {
            calls.push('job b');
            return drain.promise;
          },
        },
      ],
      steps: [
        { name: 'first', stop: () => void calls.push('first') },
        { name: 'needs-b', after: ['b'], stop: () => void calls.push('needs-b') },
      ],
    };
    const running = runShutdownPlan(plan, vi.fn());
    expect(calls).toEqual(['job a', 'job b', 'first']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).not.toContain('needs-b');
    drain.resolve(undefined);
    await running;
    expect(calls).toEqual(['job a', 'job b', 'first', 'needs-b']);
  });

  it('reports each failure and still attempts every later job and step', async () => {
    const jobFailure = new Error('job failed');
    const stepFailure = new Error('step failed');
    const failures: ShutdownFailure[] = [];
    const last = vi.fn();
    await runShutdownPlan(
      {
        jobs: [
          {
            name: 'throws',
            stop: () => {
              throw jobFailure;
            },
          },
        ],
        steps: [
          { name: 'rejects', after: ['throws'], stop: () => Promise.reject(stepFailure) },
          { name: 'last', stop: last },
        ],
      },
      (failure) => failures.push(failure)
    );
    expect(failures).toEqual([
      { kind: 'job', name: 'throws', error: jobFailure },
      { kind: 'step', name: 'rejects', error: stepFailure },
    ]);
    expect(last).toHaveBeenCalledOnce();
  });
});
