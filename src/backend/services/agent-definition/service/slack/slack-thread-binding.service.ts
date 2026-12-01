import { slackThreadBindingAccessor } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

export type { CurrentSlackThreadRoute } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

export const agentSlackThreadBinding = {
  routeForSession(sessionId: string) {
    return slackThreadBindingAccessor.routeForSession(sessionId);
  },
  routeForRun(runId: string) {
    return slackThreadBindingAccessor.routeForRun(runId);
  },
};
