import { describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import type { AdversarialReviewOutcome } from '@/shared/adversarial-review';
import {
  type ChildReviewMail,
  createChildReviewBatchRunner,
  type ReviewableChild,
} from './adversarial-review-batch.orchestrator';
import { getRecentReview } from './adversarial-review-status';
import type { StartedAdversarialReview } from './adversarial-review.orchestrator';

function child(id: string, prs: Array<[string, number, string]>): ReviewableChild {
  return {
    id,
    name: `child-${id}`,
    projectName: 'proj',
    prs: prs.map(([prId, number, state]) => ({
      id: prId,
      number,
      state,
      url: `https://github.com/o/r/pull/${number}`,
    })),
  };
}

const completed = (overrides: Partial<AdversarialReviewOutcome> = {}): AdversarialReviewOutcome =>
  ({
    kind: 'completed',
    posted: true,
    blocking: 1,
    suggestions: 2,
    nits: 0,
    summary: 'Looks risky',
    ...overrides,
  }) as AdversarialReviewOutcome;

function setup(
  children: ReviewableChild[],
  outcomes: Record<string, AdversarialReviewOutcome | Error | 'already_active'> = {}
) {
  const mails: ChildReviewMail[] = [];
  const startReview = vi.fn(
    async (_workspaceId: string, prId: string): Promise<StartedAdversarialReview> => {
      const result = outcomes[prId] ?? completed();
      if (result instanceof Error) {
        throw result;
      }
      if (result === 'already_active') {
        return { status: 'already_active', sessionId: 's', outcome: null };
      }
      return { status: 'started', sessionId: 's', outcome: Promise.resolve(result) };
    }
  );
  const runner = createChildReviewBatchRunner(
    {
      findChildren: async () => children,
      startReview,
      sendParentMail: async (mail) => {
        mails.push(mail);
      },
    },
    3
  );
  return { runner, mails, startReview };
}

describe('child review batch', () => {
  it('queues every open PR on every child and skips the rest with a reason', async () => {
    const { runner } = setup([
      child('a', [
        ['pa1', 1, 'OPEN'],
        ['pa2', 2, 'MERGED'],
      ]),
      child('b', []),
    ]);

    const { rows } = await runner.run({ parentWorkspaceId: 'p' });

    expect(rows.map((row) => [row.childWorkspaceId, row.prId, row.status, row.reason])).toEqual([
      ['a', 'pa1', 'queued', undefined],
      ['a', 'pa2', 'skipped', 'PR is merged'],
      ['b', null, 'skipped', 'no pull requests'],
    ]);
  });

  it('limits the batch to chosen children or PRs and rejects ids outside the parent', async () => {
    const { runner } = setup([
      child('a', [['pa1', 1, 'OPEN']]),
      child('b', [
        ['pb1', 3, 'OPEN'],
        ['pb2', 4, 'OPEN'],
      ]),
    ]);

    const byChild = await runner.run({ parentWorkspaceId: 'p', childWorkspaceIds: ['b'] });
    expect(byChild.rows.map((row) => row.prId)).toEqual(['pb1', 'pb2']);

    const byPr = await runner.run({ parentWorkspaceId: 'p', prIds: ['pa1'] });
    expect(byPr.rows.map((row) => row.prId)).toEqual(['pa1']);

    await expect(
      runner.run({ parentWorkspaceId: 'p', childWorkspaceIds: ['stranger'] })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(runner.run({ parentWorkspaceId: 'p', prIds: ['nope'] })).rejects.toBeInstanceOf(
      ApplicationError
    );
  });

  it('marks a PR already queued or running instead of starting a second review', async () => {
    const gate = Promise.withResolvers<AdversarialReviewOutcome>();
    const mails: ChildReviewMail[] = [];
    const runner = createChildReviewBatchRunner(
      {
        findChildren: async () => [child('a', [['pa1', 1, 'OPEN']])],
        startReview: async () => ({ status: 'started', sessionId: 's', outcome: gate.promise }),
        sendParentMail: async (mail) => {
          mails.push(mail);
        },
      },
      3
    );

    const first = await runner.run({ parentWorkspaceId: 'p' });
    const second = await runner.run({ parentWorkspaceId: 'p' });

    expect(first.rows[0]?.status).toBe('queued');
    expect(second.rows[0]?.status).toBe('already_active');
    gate.resolve(completed());
    await vi.waitFor(() => expect(mails).toHaveLength(1));
  });

  it('mails one completion for a single PR', async () => {
    const { runner, mails } = setup([child('a', [['pa1', 7, 'OPEN']])]);

    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(mails).toHaveLength(1));

    expect(mails[0]).toMatchObject({
      parentWorkspaceId: 'p',
      kind: 'COMPLETION',
      taskKey: 'adversarial-review:pa1',
      source: { id: 'a' },
    });
    expect(mails[0]?.message).toContain('1 blocking, 2 suggestions, 0 nits');
  });

  it('mails quiet per-PR progress and one rollup that includes failures', async () => {
    const { runner, mails } = setup(
      [
        child('a', [['pa1', 1, 'OPEN']]),
        child('b', [['pb1', 2, 'OPEN']]),
        child('c', [['pc1', 3, 'OPEN']]),
      ],
      {
        pb1: { kind: 'no_output' },
        pc1: new Error('Workspace session limit reached'),
      }
    );

    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() =>
      expect(mails.filter((mail) => mail.kind === 'COMPLETION')).toHaveLength(1)
    );

    expect(mails.filter((mail) => mail.kind === 'PROGRESS')).toHaveLength(3);
    const rollup = mails.find((mail) => mail.kind === 'COMPLETION');
    expect(rollup?.subject).toBe('Adversarial review batch done: 1 reviewed, 1 failed, 1 skipped');
    expect(rollup?.message).toContain('FAILED: the reviewer produced no output');
    expect(rollup?.message).toContain('Workspace session limit reached');
  });

  it('still sends the rollup when the last quiet progress mail fails', async () => {
    const mails: ChildReviewMail[] = [];
    const runner = createChildReviewBatchRunner(
      {
        findChildren: async () => [
          child('a', [['pa1', 1, 'OPEN']]),
          child('b', [['pb1', 2, 'OPEN']]),
        ],
        startReview: async () => ({
          status: 'started',
          sessionId: 's',
          outcome: Promise.resolve(completed()),
        }),
        sendParentMail: async (mail) => {
          if (mail.kind === 'PROGRESS') {
            throw new Error('mail down');
          }
          mails.push(mail);
        },
      },
      3
    );
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    expect(mails[0]?.kind).toBe('COMPLETION');
  });

  it('lists PRs that were not queued in the rollup, and sends nothing when none were', async () => {
    const { runner, mails } = setup([
      child('a', [
        ['pa1', 1, 'OPEN'],
        ['pa2', 2, 'MERGED'],
      ]),
      child('b', []),
    ]);
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    expect(mails[0]?.message).toContain('Not reviewed in this batch:');
    expect(mails[0]?.message).toContain('child-a #2: skipped, PR is merged');
    expect(mails[0]?.message).toContain('child-b: skipped, no pull requests');

    const none = setup([child('c', [['pc1', 1, 'CLOSED']])]);
    await none.runner.run({ parentWorkspaceId: 'p' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(none.mails).toHaveLength(0);
  });

  it('says findings stay in the app when posting to GitHub is off', async () => {
    const { runner, mails } = setup([child('a', [['pa1', 1, 'OPEN']])], {
      pa1: completed({ posted: false } as never),
    });
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    expect(mails[0]?.message).toContain('kept in the app only');
  });

  it('keeps the last applied limit when the setting cannot be read', async () => {
    let failing = false;
    let active = 0;
    let peak = 0;
    const runner = createChildReviewBatchRunner(
      {
        findChildren: async () => [
          child('a', [['pa1', 1, 'OPEN']]),
          child('b', [['pb1', 2, 'OPEN']]),
          child('c', [['pc1', 3, 'OPEN']]),
        ],
        startReview: async () => {
          active += 1;
          peak = Math.max(peak, active);
          const outcome = new Promise<AdversarialReviewOutcome>((resolve) =>
            setTimeout(() => {
              active -= 1;
              resolve(completed());
            }, 5)
          );
          return { status: 'started', sessionId: 's', outcome };
        },
        sendParentMail: async () => undefined,
        getConcurrencyLimit: async () => {
          if (failing) {
            throw new Error('settings unavailable');
          }
          return 1;
        },
      },
      3
    );
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(active).toBe(0), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 60));

    failing = true;
    peak = 0;
    await runner.run({ parentWorkspaceId: 'p2' });
    await vi.waitFor(() => expect(active).toBe(0), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The Admin saved 1; a failed read must not fall back to the default of 3.
    expect(peak).toBe(1);
  });

  it('uses the Admin-configured limit, read on each request', async () => {
    let configured = 1;
    let active = 0;
    let peak = 0;
    const runner = createChildReviewBatchRunner(
      {
        findChildren: async () => [
          child('a', [['pa1', 1, 'OPEN']]),
          child('b', [['pb1', 2, 'OPEN']]),
          child('c', [['pc1', 3, 'OPEN']]),
        ],
        startReview: async () => {
          active += 1;
          peak = Math.max(peak, active);
          const outcome = new Promise<AdversarialReviewOutcome>((resolve) =>
            setTimeout(() => {
              active -= 1;
              resolve(completed());
            }, 5)
          );
          return { status: 'started', sessionId: 's', outcome };
        },
        sendParentMail: async () => undefined,
        getConcurrencyLimit: async () => configured,
      },
      3
    );
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(active).toBe(0), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(peak).toBe(1);

    configured = 3;
    await runner.run({ parentWorkspaceId: 'p2' });
    await vi.waitFor(() => expect(peak).toBe(3), { timeout: 2000 });
  });

  it('exposes queue positions and records a start failure for the parent view', async () => {
    const { runner } = setup([child('a', [['pa-fail', 1, 'OPEN']])], {
      'pa-fail': new Error('Workspace session limit reached'),
    });
    await runner.run({ parentWorkspaceId: 'p' });
    await vi.waitFor(() => expect(getRecentReview('a', 'pa-fail')).not.toBeNull());
    expect(getRecentReview('a', 'pa-fail')?.outcome).toEqual({
      kind: 'failed',
      message: 'Not started: Workspace session limit reached',
    });
    await vi.waitFor(() => expect(runner.queueState().size).toBe(0));
  });

  it('runs at most the limit at once and reviews each child one at a time', async () => {
    let active = 0;
    let peak = 0;
    let started = 0;
    const perChild = new Map<string, number>();
    let peakPerChild = 0;
    const runner = createChildReviewBatchRunner(
      {
        findChildren: async () => [
          child('a', [
            ['pa1', 1, 'OPEN'],
            ['pa2', 2, 'OPEN'],
          ]),
          child('b', [['pb1', 3, 'OPEN']]),
          child('c', [['pc1', 4, 'OPEN']]),
          child('d', [['pd1', 5, 'OPEN']]),
        ],
        startReview: async (workspaceId) => {
          active += 1;
          started += 1;
          peak = Math.max(peak, active);
          perChild.set(workspaceId, (perChild.get(workspaceId) ?? 0) + 1);
          peakPerChild = Math.max(peakPerChild, perChild.get(workspaceId) ?? 0);
          const outcome = new Promise<AdversarialReviewOutcome>((resolve) =>
            setTimeout(() => {
              active -= 1;
              perChild.set(workspaceId, (perChild.get(workspaceId) ?? 1) - 1);
              resolve(completed());
            }, 5)
          );
          return { status: 'started', sessionId: 's', outcome };
        },
        sendParentMail: async () => undefined,
      },
      2
    );

    const { rows } = await runner.run({ parentWorkspaceId: 'p' });
    expect(rows.filter((row) => row.queuePosition === 0)).toHaveLength(2);
    await vi.waitFor(() => expect(active).toBe(0), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(started).toBe(5);
    expect(peak).toBe(2);
    expect(peakPerChild).toBe(1);
  });
});
