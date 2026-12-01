import type { slackDeliveryService } from '@/backend/services/agent-definition';
import type { configService } from '@/backend/services/config.service';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { jobRunner } from '@/backend/services/job-runner.service';
import type { createSlackThreadBindingReader } from './slack-thread.orchestrator';

const JOB = 'agent-slack-notifications';

export type SlackNotificationPorts = {
  slackDeliveryService?: Pick<typeof slackDeliveryService, 'reconcileNotifications'>;
  slackThreadBindingReader?: Pick<
    ReturnType<typeof createSlackThreadBindingReader>,
    'readCurrentForRun'
  >;
};

export function createSlackNotifications(
  getServices: () => SlackNotificationPorts & {
    configService: { getAgentRuntimeLimits(): { slackIntakeEnabled: boolean } } & Partial<
      Pick<typeof configService, 'getTailscaleConfig'>
    >;
  }
) {
  jobRunner.register({
    name: JOB,
    intervalMs: SERVICE_INTERVAL_MS.agentSlackNotifications,
    runImmediately: true,
    run: async (signal) => {
      const {
        configService: config,
        slackDeliveryService: delivery,
        slackThreadBindingReader,
      } = getServices();
      if (
        signal.aborted ||
        !config.getAgentRuntimeLimits().slackIntakeEnabled ||
        !delivery ||
        !slackThreadBindingReader
      ) {
        return;
      }
      await delivery.reconcileNotifications({
        readCurrent: slackThreadBindingReader.readCurrentForRun,
        origin: config.getTailscaleConfig?.()?.origin,
        signal,
      });
    },
  });
  return { start: () => jobRunner.start(JOB), stop: () => jobRunner.stop(JOB) };
}
