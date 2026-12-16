import type { AgentEventPayload } from './agent-runtime';
import type { AgentBatchRole } from './core/enums';
import type { AgentTriggerInput } from './schemas/agent-definition.schema';

export const MAX_BATCH_MEMBERS = 25;
export const MAX_BATCH_CHARACTERS = 100_000;

export type SlackCollection = NonNullable<
  Extract<AgentTriggerInput, { type: 'SLACK_MESSAGE' }>['config']['collection']
>;
export type BatchMessage = Extract<AgentEventPayload, { provider: 'SLACK'; action: 'message' }>;
export type BatchMember = Readonly<{
  id: string;
  role: AgentBatchRole;
  payload: BatchMessage;
}>;
export type BatchSubject = {
  kind: 'SLACK_BATCH';
  messages: { role: AgentBatchRole; text: string }[];
};

export type ClassifierSubject = AgentEventPayload | BatchSubject;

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

/**
 * A person's message that shares files or also sends a thread reply to the channel is stored
 * like an ordinary message, text only; the files themselves are never stored or fetched, so a
 * file share without a comment carries nothing to act on and is ignored.
 */
export const slackHumanSubtypes = ['file_share', 'thread_broadcast'] as const;

export function isOrdinarySlackMessage(message: BatchMessage) {
  return (
    message.actorType === 'HUMAN' &&
    (message.subtype === null || slackHumanSubtypes.some((type) => type === message.subtype))
  );
}

export function matchesSlackLiteral(message: BatchMessage, literal?: string) {
  return !literal || message.text.toLowerCase().includes(literal.toLowerCase());
}
