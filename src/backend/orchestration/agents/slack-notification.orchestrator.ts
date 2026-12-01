import type { slackDeliveryService } from '@/backend/services/agent-definition';
import type { configService } from '@/backend/services/config.service';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { jobRunner } from '@/backend/services/job-runner.service';
import type { createSlackFollowupRouting } from './slack-followup-routing.orchestrator';
import type { createSlackThreadBindingReader } from './slack-thread.orchestrator';

const JOB = 'agent-slack-notifications';

export type SlackNotificationPorts = {
  slackDeliveryService: Pick<typeof slackDeliveryService, 'reconcileNotifications'>;
  slackThreadBindingReader: Pick<
    ReturnType<typeof createSlackThreadBindingReader>,
    'readCurrentForRun'
  >;
  slackFollowupRouting?: Pick<ReturnType<typeof createSlackFollowupRouting>, 'postNotices'>;
};

export function createSlackNotifications(
  getServices: () => SlackNotificationPorts & {
    configService: { getAgentRuntimeLimits(): { slackIntakeEnabled: boolean } } & Partial<
      Pick<typeof configService, 'getTailscaleConfig'>
    >;
  },
  runner = jobRunner
) {
  runner.register({
    name: JOB,
    intervalMs: SERVICE_INTERVAL_MS.agentSlackNotifications,
    runImmediately: true,
    run: async (signal) => {
      const {
        configService: config,
        slackDeliveryService: delivery,
        slackThreadBindingReader,
        slackFollowupRouting,
      } = getServices();
      if (signal.aborted || !config.getAgentRuntimeLimits().slackIntakeEnabled) {
        return;
      }
      try {
        await delivery.reconcileNotifications({
          readCurrent: slackThreadBindingReader.readCurrentForRun,
          origin: config.getTailscaleConfig?.()?.origin,
          signal,
        });
      } finally {
        if (!signal.aborted) {
          await slackFollowupRouting?.postNotices(signal);
        }
      }
    },
  });
  return { start: () => runner.start(JOB), stop: () => runner.stop(JOB) };
}
