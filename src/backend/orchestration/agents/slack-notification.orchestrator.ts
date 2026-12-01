import { agentSlackThreadBinding, slackDeliveryService } from '@/backend/services/agent-definition';
import type { configService } from '@/backend/services/config.service';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { jobRunner } from '@/backend/services/job-runner.service';

const JOB = 'agent-slack-notifications';

export function createSlackNotifications(
  getConfig: () => { getAgentRuntimeLimits(): { slackIntakeEnabled: boolean } } & Partial<
    Pick<typeof configService, 'getTailscaleConfig'>
  >
) {
  jobRunner.register({
    name: JOB,
    intervalMs: SERVICE_INTERVAL_MS.agentSlackNotifications,
    runImmediately: true,
    run: async (signal) => {
      const config = getConfig();
      if (config.getAgentRuntimeLimits().slackIntakeEnabled && !signal.aborted) {
        await slackDeliveryService.reconcileNotifications({
          readCurrent: agentSlackThreadBinding.readCurrentForRun,
          origin: config.getTailscaleConfig?.()?.origin,
          signal,
        });
      }
    },
  });
  return { start: () => jobRunner.start(JOB), stop: () => jobRunner.stop(JOB) };
}
