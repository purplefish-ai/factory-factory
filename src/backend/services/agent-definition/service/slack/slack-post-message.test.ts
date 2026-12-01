import { describe, expect, it, vi } from 'vitest';
import { postSlackMessage } from './slack-post-message';

const thread = { channel: 'C123', threadTs: '100.000001', text: 'Finding' };
const success = { ok: true, channel: 'C123', ts: '101.000002' };

describe('postSlackMessage', () => {
  it('uses a JSON body with the exact thread root and returns a validated receipt', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(success));
    await expect(postSlackMessage(request, 'test-token', thread)).resolves.toEqual({
      status: 'SENT',
      slackChannelId: 'C123',
      slackMessageTs: '101.000002',
    });
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe('https://slack.com/api/chat.postMessage');
    expect(options).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    });
    expect(JSON.parse(String(options?.body))).toEqual({
      channel: 'C123',
      thread_ts: '100.000001',
      text: 'Finding',
      reply_broadcast: false,
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it('only retries a definitive rate limit', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }));
    await expect(postSlackMessage(request, 'test-token', thread)).resolves.toEqual({
      status: 'RETRYABLE',
      reasonCode: 'SLACK_POST_RATE_LIMITED',
      retryAfterMs: 5000,
    });
  });

  it('reports a definitive missing scope with actionable fixed evidence', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: false, error: 'missing_scope', token: 'ignored' }));
    await expect(postSlackMessage(request, 'test-token', thread)).resolves.toEqual({
      status: 'FAILED',
      reasonCode: 'SLACK_POST_MISSING_SCOPE',
    });
  });

  it.each([
    () => Response.json({ ...success, channel: 'C999' }),
    () => Response.json({ ok: true }),
    () => Response.json({ ok: false, error: 'internal_error' }),
    () => Response.json({ ok: false, error: 'fatal_error' }),
    () => new Response('unreadable'),
    () => new Response(null, { status: 500 }),
  ])('treats responses that may follow a successful send as uncertain', async (response) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response());
    await expect(postSlackMessage(request, 'test-token', thread)).resolves.toEqual({
      status: 'UNCERTAIN',
      reasonCode: 'SLACK_POST_UNCONFIRMED',
    });
  });

  it('does not treat a lost connection as proof the message was rejected', async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error('connection lost'));
    await expect(postSlackMessage(request, 'test-token', thread)).resolves.toEqual({
      status: 'UNCERTAIN',
      reasonCode: 'SLACK_POST_UNCONFIRMED',
    });
  });
});
