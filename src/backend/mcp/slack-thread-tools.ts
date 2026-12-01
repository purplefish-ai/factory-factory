import { z } from 'zod';
import {
  slackThreadReadInputSchema,
  slackThreadReadResultSchema,
  slackThreadReplyInputSchema,
  slackThreadReplyResultSchema,
} from '@/shared/slack-thread';

export type SlackThreadToolAccess = { token: string; canReply: boolean };

const readTool = {
  name: 'read_slack_thread',
  description:
    'Read messages from the Slack thread linked to this session. Omitting after returns messages after the triggering reaction. While hasMore is true, pass the returned nextAfter value as after.',
  inputSchema: z.toJSONSchema(slackThreadReadInputSchema, { io: 'input' }),
};

const replyTool = {
  name: 'reply_to_slack_thread',
  description:
    'Post to the Slack thread linked to this session. Reuse the same replyKey and text if retrying a reply. Only SENT confirms posting. Do not retry an UNCERTAIN delivery.',
  inputSchema: z.toJSONSchema(slackThreadReplyInputSchema, { io: 'input' }),
};

export function listSlackThreadTools(access: SlackThreadToolAccess | null) {
  if (!access) {
    return [];
  }
  return access.canReply ? [readTool, replyTool] : [readTool];
}

const resultEnvelope = z.object({
  result: z.object({ data: z.object({ json: z.unknown() }) }).optional(),
  error: z
    .object({
      json: z.object({ data: z.object({ code: z.string() }).optional() }).optional(),
    })
    .optional(),
});

class SlackThreadRequestError extends Error {}

async function request(
  fetcher: typeof fetch,
  apiBase: string,
  access: SlackThreadToolAccess,
  action: 'read' | 'reply',
  input: unknown
): Promise<unknown> {
  const response = await fetcher(new URL(`/api/trpc/slackThread.${action}`, apiBase), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${access.token}`,
    },
    body: JSON.stringify({ json: input }),
    redirect: 'error',
    signal: AbortSignal.timeout(45_000),
  });
  const envelope = resultEnvelope.parse(await response.json());
  if (!(response.ok && envelope.result)) {
    switch (envelope.error?.json?.data?.code) {
      case 'CONFLICT':
        throw new SlackThreadRequestError(
          'This reply key was already used for a different Slack reply.'
        );
      case 'NOT_FOUND':
      case 'FORBIDDEN':
        throw new SlackThreadRequestError('Slack thread access is unavailable for this session.');
      default:
        throw new Error('Factory Factory could not complete the Slack thread request.');
    }
  }
  return envelope.result.data.json;
}

export async function callSlackThreadTool(
  name: string,
  args: unknown,
  apiBase: string,
  access: SlackThreadToolAccess | null,
  fetcher: typeof fetch = fetch
) {
  const action = name === readTool.name ? 'read' : name === replyTool.name ? 'reply' : null;
  if (!action) {
    return null;
  }
  if (!access || (action === 'reply' && !access.canReply)) {
    return {
      content: [{ type: 'text', text: 'Slack thread access is unavailable.' }],
      isError: true,
    };
  }

  try {
    if (action === 'read') {
      const input = slackThreadReadInputSchema.parse(args);
      const result = slackThreadReadResultSchema.parse(
        await request(fetcher, apiBase, access, action, input)
      );
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    const input = slackThreadReplyInputSchema.parse(args);
    const result = slackThreadReplyResultSchema.parse(
      await request(fetcher, apiBase, access, action, input)
    );
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (error) {
    // A transport error can leave a reply in flight. Keep its retry key and
    // avoid returning provider errors, request details or headers to the agent.
    return {
      content: [
        {
          type: 'text',
          text:
            error instanceof SlackThreadRequestError
              ? error.message
              : action === 'reply'
                ? 'Slack reply status is unavailable. Check with the same reply key and text.'
                : 'Could not read the linked Slack thread.',
        },
      ],
      isError: true,
    };
  }
}
