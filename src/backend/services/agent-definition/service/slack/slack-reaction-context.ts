import { z } from 'zod';
import { evaluationExplanations } from '@/backend/services/agent-definition/resources/agent-evaluation-explanations';
import { compareSlackTimestamps } from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { isSlackVerificationText } from '@/backend/services/agent-definition/resources/slack/slack-verification';
import type { AgentEventPayload } from '@/shared/agent-runtime';
import type { AgentRunInput, AgentTriggerInput } from '@/shared/schemas/agent-definition.schema';
import {
  boundedSlackContextText,
  normalizeSlackContextMessage,
  readSlackContextBody,
  readSlackContextPage,
  readSlackThreadContext,
  SLACK_CONTEXT_CHARACTER_LIMIT,
  slackContextBlock,
  slackContextFailureOutcome,
  slackContextFailures,
  slackContextMessageSchema,
  type SlackContextMessage,
  type SlackContextOutcome,
} from './slack-event-context';
import { slackMessagePermalink } from './slack-event-message';

type Reaction = Extract<AgentEventPayload, { action: 'reaction_added' }>;
export type SlackReactionContextEvent = { id: string; connectionId: string; payload: Reaction };
export type SlackReactionContextConfig = Extract<
  AgentTriggerInput,
  { type: 'SLACK_REACTION' }
>['config'];
export type SlackReactionContextOutcome =
  | {
      status: 'RESOLVED';
      context: AgentRunInput['context'];
      slackReaction: NonNullable<AgentRunInput['slackReaction']>;
      sourceUrl: string;
    }
  | { status: 'VERIFICATION_MESSAGE' }
  | Extract<SlackContextOutcome, { status: 'FAILED' }>;

export type SlackThreadAddress = {
  channelId: string;
  threadRootTs: string;
  reactionTs: string;
};

export type SlackThreadReadOutcome =
  | {
      status: 'OK';
      messages: { ts: string; authorId: string | null; text: string; permalink: string }[];
      nextAfter: string | null;
      hasMore: boolean;
    }
  | { status: 'UNAVAILABLE' | 'RATE_LIMITED' | 'MISSING_SCOPE'; retryAfterMs?: number };

const reactionTargetSchema = z.object({
  ok: z.literal(true),
  type: z.literal('message'),
  channel: z.string(),
  message: slackContextMessageSchema,
});

export async function resolveSlackReactionContext(
  { event, config }: { event: SlackReactionContextEvent; config: SlackReactionContextConfig },
  dependencies: {
    request: typeof fetch;
    credentials(): Promise<{ token: string; workspaceId: string; appId: string | null } | null>;
  },
  signal: AbortSignal
): Promise<SlackReactionContextOutcome> {
  const { payload } = event;
  if (config.channelIds[0] !== payload.channelId) {
    return {
      status: 'FAILED',
      reasonCode: 'SLACK_CONTEXT_NOT_SELECTED',
      explanation: evaluationExplanations.slackContextNotSelected,
      retryable: false,
    };
  }
  try {
    const { request } = dependencies;
    const credentials = await dependencies.credentials();
    if (
      !credentials ||
      credentials.workspaceId !== payload.workspaceId ||
      credentials.appId !== payload.appId
    ) {
      throw slackContextFailures.notConnected();
    }
    const address = await fetchReactionTarget(payload, request, credentials.token, signal);
    if (!address) {
      return { status: 'VERIFICATION_MESSAGE' };
    }
    const { target, rootTs } = address;
    const sourceUrl = slackMessagePermalink(payload.channelId, target.ts, rootTs);
    const focus = slackContextBlock('Reacted-to message from', target);
    const firstContext = {
      id: `${event.id}:reaction`,
      text: [
        `Slack reaction :${payload.emoji}: by ${JSON.stringify(payload.actorId)}`,
        `Message link: ${sourceUrl}`,
        'Message text reflects what Slack returned when context was fetched.',
        focus,
      ].join('\n\n'),
      url: sourceUrl,
    };
    const context = [firstContext];
    let lastContextTs = target.ts;
    if (config.includeThread) {
      const thread = await readReactionThread(
        event,
        target,
        rootTs,
        firstContext.text.length,
        (method, query) => readSlackContextPage(request, credentials.token, method, query, signal)
      );
      context.push(thread.item);
      lastContextTs = thread.lastContextTs;
    }
    return {
      status: 'RESOLVED',
      context,
      slackReaction: { threadRootTs: rootTs, lastContextTs },
      sourceUrl,
    };
  } catch (error) {
    return slackContextFailureOutcome(error);
  }
}

async function readReactionThread(
  event: SlackReactionContextEvent,
  target: SlackContextMessage,
  rootTs: string,
  focusLength: number,
  readPage: Parameters<typeof readSlackThreadContext>[0]
) {
  const { payload } = event;
  const thread = await readSlackThreadContext(
    readPage,
    { channelId: payload.channelId, eventTs: payload.reactionTs },
    rootTs,
    true
  );
  if (!thread.root || (!thread.unread && target.ts !== rootTs && !thread.seen.has(target.ts))) {
    throw slackContextFailures.channelUnavailable();
  }
  const lastContextTs = thread.lastSeenTs ?? rootTs;
  const root = target.ts === rootTs ? null : slackContextBlock('Thread start from', thread.root);
  const { replies, omitted } = reactionReplies(thread, target, focusLength, root);
  const item = {
    id: `${event.id}:thread`,
    url: slackMessagePermalink(payload.channelId, rootTs, rootTs),
    text: [
      `Slack thread up to the reaction. Last timestamp read: ${lastContextTs}.`,
      ...(root ? [root] : []),
      ...(omitted > 0 ? [`[${omitted} earlier replies omitted.]`] : []),
      ...replies,
      ...(thread.unread
        ? ['[The thread exceeded the startup read limit. More replies may be available.]']
        : []),
    ].join('\n\n'),
  };
  return { item, lastContextTs };
}

async function fetchReactionTarget(
  payload: Reaction,
  request: typeof fetch,
  token: string,
  signal: AbortSignal
) {
  const raw = await readSlackContextBody(
    request,
    token,
    'reactions.get',
    { channel: payload.channelId, timestamp: payload.messageTs },
    signal
  );
  const parsed = reactionTargetSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.channel !== payload.channelId ||
    parsed.data.message.ts !== payload.messageTs
  ) {
    throw slackContextFailures.failed();
  }
  const { message } = parsed.data;
  if (
    message.type === 'message' &&
    message.user &&
    message.bot_id === undefined &&
    message.bot_profile === undefined &&
    message.subtype === undefined &&
    message.thread_ts === undefined &&
    !message.hidden &&
    isSlackVerificationText(message.text ?? '')
  ) {
    return null;
  }
  const target = normalizeSlackContextMessage(message);
  const rootTs = message.thread_ts ?? message.ts;
  if (!target || compareSlackTimestamps(rootTs, target.ts) > 0) {
    throw slackContextFailures.failed();
  }
  return { target, rootTs };
}

function reactionReplies(
  thread: Awaited<ReturnType<typeof readSlackThreadContext>>,
  target: SlackContextMessage,
  focusLength: number,
  root: string | null
) {
  const replies: string[] = [];
  const count = thread.total - Number(thread.seen.has(target.ts) && target.ts !== thread.root?.ts);
  let available = SLACK_CONTEXT_CHARACTER_LIMIT - focusLength - (root?.length ?? 0) - 1000;
  for (const reply of [...thread.messages].reverse()) {
    if (reply.ts === target.ts) {
      continue;
    }
    const block = slackContextBlock('Reply from', reply);
    if (block.length + 2 > available || replies.length >= (root ? 98 : 99)) {
      break;
    }
    replies.push(block);
    available -= block.length + 2;
  }
  return { replies: replies.reverse(), omitted: count - replies.length };
}

type LiveMessages = {
  after: string;
  messages: Extract<SlackThreadReadOutcome, { status: 'OK' }>['messages'];
  nextAfter: string | null;
  limit: number;
  remaining: number;
};

function collectLivePage(
  collected: LiveMessages,
  page: Awaited<ReturnType<typeof readSlackContextPage>>,
  binding: SlackThreadAddress
) {
  const ordered = [...page.messages].sort((left, right) =>
    compareSlackTimestamps(left.ts, right.ts)
  );
  for (const raw of ordered) {
    if (
      compareSlackTimestamps(raw.ts, collected.nextAfter ?? collected.after) <= 0 ||
      (raw.thread_ts && raw.thread_ts !== binding.threadRootTs)
    ) {
      continue;
    }
    const message = normalizeSlackContextMessage(raw);
    if (message && !appendLiveReply(collected, message, binding)) {
      return false;
    }
    collected.nextAfter = raw.ts;
  }
  return true;
}
function appendLiveReply(
  collected: LiveMessages,
  message: SlackContextMessage,
  binding: SlackThreadAddress
) {
  const text = boundedSlackContextText(message.text);
  if (collected.messages.length >= collected.limit || text.length > collected.remaining) {
    return false;
  }
  collected.messages.push({
    ts: message.ts,
    authorId: message.authorId,
    text,
    permalink: slackMessagePermalink(binding.channelId, message.ts, binding.threadRootTs),
  });
  collected.remaining -= text.length;
  return true;
}

/** Read only the verified root, with a timestamp cursor that survives tool reloads. */
export async function readSlackThreadMessages(
  { binding, after, limit }: { binding: SlackThreadAddress; after?: string; limit: number },
  request: typeof fetch,
  token: string,
  signal: AbortSignal
): Promise<SlackThreadReadOutcome> {
  try {
    return await loadThreadMessages({ binding, after, limit }, request, token, signal);
  } catch (error) {
    const failure = slackContextFailureOutcome(error);
    if (failure.reasonCode === 'SLACK_CONTEXT_RATE_LIMITED') {
      return { status: 'RATE_LIMITED', retryAfterMs: failure.retryAfterMs };
    }
    return {
      status:
        failure.reasonCode === 'SLACK_CONTEXT_MISSING_SCOPE' ? 'MISSING_SCOPE' : 'UNAVAILABLE',
    };
  }
}

async function loadThreadMessages(
  { binding, after, limit }: { binding: SlackThreadAddress; after?: string; limit: number },
  request: typeof fetch,
  token: string,
  signal: AbortSignal
): Promise<SlackThreadReadOutcome> {
  const collected: LiveMessages = {
    after: after ?? binding.reactionTs,
    messages: [],
    nextAfter: null,
    limit,
    remaining: SLACK_CONTEXT_CHARACTER_LIMIT,
  };
  let cursor = '';
  let hasMore = false;
  for (let index = 0; index < 5; index++) {
    const page = await readSlackContextPage(
      request,
      token,
      'conversations.replies',
      {
        channel: binding.channelId,
        ts: binding.threadRootTs,
        oldest: collected.after,
        inclusive: 'false',
        limit: String(limit + 1),
        ...(cursor ? { cursor } : {}),
      },
      signal
    );
    if (!collectLivePage(collected, page, binding)) {
      hasMore = true;
      break;
    }
    cursor = page.response_metadata?.next_cursor ?? '';
    hasMore = Boolean(cursor) || (page.has_more ?? false);
    if (!cursor || collected.messages.length >= limit) {
      break;
    }
  }
  return { status: 'OK', messages: collected.messages, nextAfter: collected.nextAfter, hasMore };
}
