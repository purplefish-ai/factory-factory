import { z } from 'zod';
import { retryAfterMs, slackFailureSchema } from './slack-api';

export const slackPostTimeoutMs = 10_000;

export type SlackPostMessage = {
  channel: string;
  threadTs?: string;
  text: string;
};

export type SlackPostResult =
  | { status: 'SENT'; slackChannelId: string; slackMessageTs: string }
  | { status: 'RETRYABLE'; reasonCode: 'SLACK_POST_RATE_LIMITED'; retryAfterMs: number }
  | { status: 'FAILED' | 'UNCERTAIN'; reasonCode: string };

const receiptSchema = z.object({
  ok: z.literal(true),
  channel: z.string().regex(/^[CGD][A-Z0-9]+$/),
  ts: z.string().regex(/^\d{1,20}\.\d{1,20}$/),
});

const definitiveErrors = new Map([
  ['missing_scope', 'SLACK_POST_MISSING_SCOPE'],
  ['invalid_auth', 'SLACK_POST_INVALID_AUTH'],
  ['not_authed', 'SLACK_POST_INVALID_AUTH'],
  ['token_expired', 'SLACK_POST_INVALID_AUTH'],
  ['token_revoked', 'SLACK_POST_INVALID_AUTH'],
  ['channel_not_found', 'SLACK_POST_DESTINATION_UNAVAILABLE'],
  ['not_in_channel', 'SLACK_POST_DESTINATION_UNAVAILABLE'],
  ['is_archived', 'SLACK_POST_DESTINATION_UNAVAILABLE'],
  ['cannot_reply_to_message', 'SLACK_POST_DESTINATION_UNAVAILABLE'],
  ['no_permission', 'SLACK_POST_PERMISSION_DENIED'],
  ['restricted_action', 'SLACK_POST_PERMISSION_DENIED'],
  ['invalid_arguments', 'SLACK_POST_INVALID_ARGUMENTS'],
  ['msg_too_long', 'SLACK_POST_INVALID_ARGUMENTS'],
  ['no_text', 'SLACK_POST_INVALID_ARGUMENTS'],
]);

const uncertain: SlackPostResult = {
  status: 'UNCERTAIN',
  reasonCode: 'SLACK_POST_UNCONFIRMED',
};

function rateLimited(response: Response): SlackPostResult {
  return {
    status: 'RETRYABLE',
    reasonCode: 'SLACK_POST_RATE_LIMITED',
    retryAfterMs: retryAfterMs(response.headers.get('Retry-After')) ?? 30_000,
  };
}

/** Writes cannot use the read API's retry policy. Slack may have accepted a send
 * before a timeout, transport error, or unexpected response. */
export async function postSlackMessage(
  request: typeof fetch,
  token: string,
  input: SlackPostMessage,
  signal?: AbortSignal
): Promise<SlackPostResult> {
  const timeout = AbortSignal.timeout(slackPostTimeoutMs);
  try {
    const response = await request('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: input.channel,
        ...(input.threadTs && { thread_ts: input.threadTs, reply_broadcast: false }),
        text: input.text,
        unfurl_links: false,
        unfurl_media: false,
      }),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 429) {
      return rateLimited(response);
    }
    if (response.status >= 500) {
      return uncertain;
    }
    const body: unknown = await response.json();
    const receipt = receiptSchema.safeParse(body);
    if (response.ok && receipt.success) {
      const { channel, ts } = receipt.data;
      if (input.threadTs ? channel !== input.channel : !channel.startsWith('D')) {
        return uncertain;
      }
      return { status: 'SENT', slackChannelId: channel, slackMessageTs: ts };
    }
    const failure = slackFailureSchema.safeParse(body);
    if (!failure.success) {
      return uncertain;
    }
    if (failure.data.error === 'ratelimited') {
      return rateLimited(response);
    }
    const reasonCode = definitiveErrors.get(failure.data.error);
    return reasonCode ? { status: 'FAILED', reasonCode } : uncertain;
  } catch {
    return uncertain;
  }
}
