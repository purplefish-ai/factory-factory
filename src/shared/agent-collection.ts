import type { AgentEventPayload } from './agent-runtime';
import type { AgentTriggerInput } from './schemas/agent-definition.schema';

export type SlackCollection = NonNullable<
  Extract<AgentTriggerInput, { type: 'SLACK_MESSAGE' }>['config']['collection']
>;
export type BatchMessage = Extract<AgentEventPayload, { provider: 'SLACK'; action: 'message' }>;
export type BatchSubject = {
  kind: 'SLACK_BATCH';
  messages: { role: 'TRIGGER' | 'CONTINUATION'; text: string }[];
};

export function collectionFor(trigger: AgentTriggerInput): SlackCollection | undefined {
  return trigger.type === 'SLACK_MESSAGE' ? trigger.config.collection : undefined;
}

/** The ledger separately scopes these keys by connection, trigger, revisions and activation. */
export function partition(message: BatchMessage, mode: SlackCollection['groupBy']): string {
  const { workspaceId, appId, channelId, eventTs, threadTs, actorId } = message;
  const scope = [workspaceId, appId, channelId, mode];
  switch (mode) {
    case 'THREAD':
      return JSON.stringify([...scope, threadTs ?? eventTs]);
    case 'SENDER':
      return JSON.stringify([...scope, actorId, threadTs === eventTs ? null : threadTs]);
    case 'CHANNEL':
      return JSON.stringify(scope);
  }
}

/** Exclusive membership deadline, based on ledger receipt times in milliseconds. */
export function readyAt(firstMs: number, lastMs: number, policy: SlackCollection): number {
  return Math.min(lastMs + policy.quietSeconds * 1000, firstMs + policy.maxSeconds * 1000);
}
