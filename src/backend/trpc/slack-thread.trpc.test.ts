import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { ApplicationError } from '@/backend/lib/application-error';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { slackThreadRouter } from './slack-thread.trpc';
import { createContext } from './trpc';

function fixture(authorization?: string) {
  const read = vi.fn((credential: string | undefined) => {
    if (credential !== 'Bearer test-capability') {
      return Promise.reject(new ApplicationError('NOT_FOUND', 'No Slack thread grant.'));
    }
    return Promise.resolve({ status: 'OK', messages: [], nextAfter: null, hasMore: false });
  });
  const reply = vi.fn();
  const appContext = unsafeCoerce<AppContext>({
    services: {
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
        getBackendHost: () => 'localhost',
      },
      slackThread: { read, reply },
    },
  });
  const req = unsafeCoerce<Request>({
    ip: '127.0.0.1',
    socket: { localPort: 3001 },
    headers: { authorization, host: 'localhost:3001' },
  });
  return { api: slackThreadRouter.createCaller(createContext(appContext)({ req })), read, reply };
}

describe('Slack thread route', () => {
  it('forwards a header capability and only accepts pagination', async () => {
    const { api, read } = fixture('Bearer test-capability');
    await expect(api.read({})).resolves.toMatchObject({ status: 'OK' });
    expect(read).toHaveBeenCalledExactlyOnceWith('Bearer test-capability', { limit: 25 });
    await expect(api.read(unsafeCoerce({ sessionId: 'another-session' }))).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('forwards the header capability and sanitized reply to the delegate', async () => {
    const authorization = 'Bearer test-capability';
    const { api, reply } = fixture(authorization);
    const receipt = {
      status: 'SENT',
      permalink: 'https://slack.com/archives/C1/p1733051300000009',
      slackMessageTs: '1733051300.000009',
      reasonCode: null,
    };
    reply.mockResolvedValue(receipt);

    await expect(
      api.reply({ kind: 'FINAL', message: '  Finding  ', replyKey: '  find  ' })
    ).resolves.toEqual(receipt);
    expect(reply).toHaveBeenCalledExactlyOnceWith(authorization, {
      kind: 'FINAL',
      message: 'Finding',
      replyKey: 'find',
    });
  });

  it('does not authorize a local request without a capability or accept destination arguments', async () => {
    const { api, read, reply } = fixture();
    await expect(api.read({})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(read).toHaveBeenCalledWith(undefined, { limit: 25 });
    await expect(
      api.reply(
        unsafeCoerce({ kind: 'FINAL', message: 'Finding', replyKey: 'find', channelId: 'C2' })
      )
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(reply).not.toHaveBeenCalled();
  });
});
