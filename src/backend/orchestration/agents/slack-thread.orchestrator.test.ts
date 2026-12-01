import { describe, expect, it, vi } from 'vitest';
import { createSlackThreadActions } from './slack-thread.orchestrator';

function fixture() {
  const binding = {
    id: 'binding',
    runId: 'run',
    connectionId: 'slack',
    workspaceId: 'T1',
    appId: 'A1',
    channelId: 'C1',
    threadRootTs: '1733051200.000001',
    messageTs: '1733051200.000001',
    reactionTs: '1733051300.000008',
    emoji: 'mag',
    reactorId: 'U1',
    ffWorkspaceId: 'workspace',
    canReply: true,
    notifyOutcome: true,
    notifyQuestion: false,
    triggerLabel: 'Investigate',
  };
  const readBinding = vi.fn(async (sessionId: string) =>
    sessionId === 'session' ? binding : null
  );
  const readThread = vi.fn(async () => ({
    status: 'OK' as const,
    messages: [],
    nextAfter: null,
    hasMore: false,
  }));
  const reply = vi.fn(async () => ({
    status: 'SENT' as const,
    permalink: 'https://example.slack.com/archives/C1/p1733051300000009',
    slackMessageTs: '1733051300.000009',
    reasonCode: null,
  }));
  const actions = createSlackThreadActions({ readBinding, readThread, reply });
  let active = false;
  const runtime = {
    sessionId: 'session',
    workspaceId: 'workspace',
    incarnationId: 'one',
    isActive: () => active,
  };
  return {
    actions,
    binding,
    readBinding,
    readThread,
    reply,
    runtime,
    activate: () => {
      active = true;
    },
    stop: () => {
      active = false;
    },
  };
}

describe('Slack thread actions', () => {
  it('requires the matching workspace and the published active incarnation', async () => {
    const { actions, runtime, activate, stop, readThread, binding } = fixture();
    await expect(actions.prepareMcpGrant({ ...runtime, workspaceId: 'child' })).resolves.toBeNull();
    await expect(actions.prepareMcpGrant({ ...runtime, sessionId: 'other' })).resolves.toBeNull();
    const grant = await actions.prepareMcpGrant(runtime);
    expect(grant?.canReply).toBe(true);
    const authorization = `Bearer ${grant?.token}`;
    await expect(actions.read(authorization, { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    activate();
    await expect(actions.read(authorization, { limit: 25 })).resolves.toMatchObject({
      status: 'OK',
    });
    expect(readThread).toHaveBeenCalledWith({ binding, after: binding.reactionTs, limit: 25 });
    stop();
    await expect(actions.read(authorization, { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('fails closed after a rule change and preserves the admission-time reply ceiling', async () => {
    const { actions, runtime, activate, readBinding, binding, reply } = fixture();
    readBinding.mockResolvedValue({ ...binding, canReply: false });
    const grant = await actions.prepareMcpGrant(runtime);
    expect(grant?.canReply).toBe(false);
    activate();
    readBinding.mockResolvedValue(binding);
    const authorization = `Bearer ${grant?.token}`;
    await expect(
      actions.reply(authorization, { kind: 'FINAL', message: 'Finding', replyKey: 'first' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    readBinding.mockResolvedValue(null);
    await expect(actions.read(authorization, { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(reply).not.toHaveBeenCalled();
  });

  it('keeps revoked and invented grants inactive', async () => {
    const { actions, runtime, activate } = fixture();
    const grant = await actions.prepareMcpGrant(runtime);
    activate();
    grant?.revoke();
    await expect(actions.read(`Bearer ${grant?.token}`, { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(actions.read('Bearer ffst_invented', { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('discards a thread result when the grant is revoked during the read', async () => {
    const { actions, runtime, activate, stop, readThread } = fixture();
    const entered = Promise.withResolvers<void>();
    const result = Promise.withResolvers<Awaited<ReturnType<typeof readThread>>>();
    readThread.mockImplementation(() => {
      entered.resolve();
      return result.promise;
    });
    const grant = await actions.prepareMcpGrant(runtime);
    activate();
    const reading = actions.read(`Bearer ${grant?.token}`, { limit: 25 });
    await entered.promise;
    stop();
    result.resolve({ status: 'OK', messages: [], nextAfter: null, hasMore: false });
    await expect(reading).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
