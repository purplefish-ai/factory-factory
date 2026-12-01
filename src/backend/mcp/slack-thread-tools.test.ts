import { describe, expect, it, vi } from 'vitest';
import { callSlackThreadTool, listSlackThreadTools } from './slack-thread-tools';

const token = 'ffst_example';
const access = { token, canReply: true };
const base = 'http://localhost:3001';

describe('workspace Slack MCP tools', () => {
  it('advertises open-thread reads and only advertises writes when granted', () => {
    expect(listSlackThreadTools(null)).toEqual([]);
    expect(listSlackThreadTools({ ...access, canReply: false }).map((tool) => tool.name)).toEqual([
      'read_slack_thread',
    ]);
    expect(listSlackThreadTools(access).map((tool) => tool.name)).toEqual([
      'read_slack_thread',
      'reply_to_slack_thread',
    ]);
  });

  it('passes the grant only in the authorization header, with only read pagination in the body', async () => {
    const result = { status: 'OK', messages: [], nextAfter: null, hasMore: false };
    const transport = vi.fn(async () => Response.json({ result: { data: { json: result } } }));
    await expect(
      callSlackThreadTool('read_slack_thread', {}, base, access, transport)
    ).resolves.toEqual({
      content: [{ type: 'text', text: JSON.stringify(result) }],
    });
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      new URL(`${base}/api/trpc/slackThread.read`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: '{"json":{"limit":25}}',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }
    );
  });

  it('validates posting without accepting another destination or revealing transport errors', async () => {
    const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error(token));
    const reply = { kind: 'QUESTION', message: 'What happened?', replyKey: 'first-question' };
    await expect(
      callSlackThreadTool(
        'reply_to_slack_thread',
        { ...reply, channelId: 'elsewhere' },
        base,
        access,
        transport
      )
    ).resolves.toMatchObject({ isError: true });
    expect(transport).not.toHaveBeenCalled();

    const failure = await callSlackThreadTool(
      'reply_to_slack_thread',
      reply,
      base,
      access,
      transport
    );
    expect(transport).toHaveBeenCalledOnce();
    expect(failure).toMatchObject({ isError: true });
    expect(JSON.stringify(failure)).not.toContain(token);
  });

  it('only returns a Slack HTTPS permalink for a sent reply', async () => {
    const reply = { kind: 'FINAL', message: 'Finding', replyKey: 'final-finding' };
    const result = { status: 'SENT', slackMessageTs: '1733051300.000009', reasonCode: null };
    const transport = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        Response.json({
          result: {
            data: {
              json: { ...result, permalink: 'https://example.com/archives/C1/p1733051300000009' },
            },
          },
        })
      )
    );
    await expect(
      callSlackThreadTool('reply_to_slack_thread', reply, base, access, transport)
    ).resolves.toMatchObject({ isError: true });
    const permalink = 'https://slack.com/archives/C1/p1733051300000009';
    transport.mockImplementation(() =>
      Promise.resolve(
        Response.json({
          result: { data: { json: { ...result, permalink } } },
        })
      )
    );
    await expect(
      callSlackThreadTool('reply_to_slack_thread', reply, base, access, transport)
    ).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: result.status,
            permalink,
            slackMessageTs: result.slackMessageTs,
            reasonCode: result.reasonCode,
          }),
        },
      ],
    });
  });
});
