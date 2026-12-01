import { expect, it, vi } from 'vitest';
import { JobRunner } from '@/backend/services/job-runner.service';
import { createSlackNotifications } from './slack-notification.orchestrator';

it.each([true, false])(
  'runs Slack notification reconciliation only when enabled (%s)',
  async (enabled) => {
    const runner = new JobRunner();
    const readCurrentForRun = vi.fn().mockResolvedValue(null);
    const reconcileNotifications = vi.fn().mockResolvedValue(undefined);
    const job = createSlackNotifications(
      () => ({
        configService: {
          getAgentRuntimeLimits: () => ({ slackIntakeEnabled: enabled }),
        },
        slackDeliveryService: { reconcileNotifications },
        slackThreadBindingReader: { readCurrentForRun },
      }),
      runner
    );

    job.start();
    try {
      await runner.waitForCurrentRun('agent-slack-notifications');
      if (enabled) {
        expect(reconcileNotifications).toHaveBeenCalledExactlyOnceWith({
          readCurrent: readCurrentForRun,
          origin: undefined,
          signal: expect.any(AbortSignal),
        });
      } else {
        expect(reconcileNotifications).not.toHaveBeenCalled();
      }
    } finally {
      await job.stop();
    }
  }
);

it('still checks forwarding notices when DM reconciliation fails', async () => {
  const runner = new JobRunner();
  const postNotices = vi.fn().mockResolvedValue(undefined);
  const job = createSlackNotifications(
    () => ({
      configService: { getAgentRuntimeLimits: () => ({ slackIntakeEnabled: true }) },
      slackDeliveryService: {
        reconcileNotifications: vi.fn().mockRejectedValue(new Error('The DM store is unavailable')),
      },
      slackThreadBindingReader: { readCurrentForRun: vi.fn().mockResolvedValue(null) },
      slackFollowupRouting: { postNotices },
    }),
    runner
  );

  job.start();
  try {
    await runner.waitForCurrentRun('agent-slack-notifications');
    expect(postNotices).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal));
  } finally {
    await job.stop();
  }
});
