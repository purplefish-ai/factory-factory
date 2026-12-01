import { slackThreadBindingAccessor } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';
import { configService } from '@/backend/services/config.service';

export type { CurrentSlackThreadBinding } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

export const agentSlackThreadBinding = {
  readCurrent(sessionId: string) {
    return configService.getAgentRuntimeLimits().slackIntakeEnabled
      ? slackThreadBindingAccessor.readCurrent(sessionId)
      : Promise.resolve(null);
  },
  readCurrentForRun(runId: string) {
    return configService.getAgentRuntimeLimits().slackIntakeEnabled
      ? slackThreadBindingAccessor.readCurrentForRun(runId)
      : Promise.resolve(null);
  },
};
