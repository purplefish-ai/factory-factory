import { ApplicationError } from '@/backend/lib/application-error';
import { collectionFor } from '@/shared/agent-collection';
import type { AgentTriggerInput } from '@/shared/schemas/agent-definition.schema';

export const slackCollectionUnavailable = 'Grouped Slack messages are not available yet.';

/** Temporary until grouped intake, recovery and admission are verified together. */
export function blocksSlackCollection(trigger: AgentTriggerInput) {
  return collectionFor(trigger) !== undefined;
}

export function assertSlackCollectionSupported(triggers: AgentTriggerInput[]) {
  if (triggers.some(blocksSlackCollection)) {
    throw new ApplicationError('PRECONDITION_FAILED', slackCollectionUnavailable);
  }
}
