import { describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import type { Prisma } from '@prisma-gen/client';
import {
  createSlackThreadActions,
  createSlackThreadBindingReader,
} from './slack-thread.orchestrator';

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

  it('denies a previously writable grant when the current rule switches to read only', async () => {
    const { actions, runtime, activate, readBinding, binding, reply } = fixture();
    const grant = await actions.prepareMcpGrant(runtime);
    expect(grant?.canReply).toBe(true);
    activate();
    const authorization = `Bearer ${grant?.token}`;
    const input = { kind: 'FINAL' as const, message: 'Finding', replyKey: 'first' };
    await expect(actions.reply(authorization, input)).resolves.toMatchObject({ status: 'SENT' });
    expect(reply).toHaveBeenCalledExactlyOnceWith({
      binding,
      input,
      authorize: expect.any(Function),
    });

    readBinding.mockResolvedValue({ ...binding, canReply: false });
    await expect(
      actions.reply(authorization, { ...input, replyKey: 'second' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reply).toHaveBeenCalledOnce();
  });

  it('keeps revoked and invented grants inactive', async () => {
    const { actions, runtime, activate } = fixture();
    const grant = await actions.prepareMcpGrant(runtime);
    activate();
    grant?.revoke();
    await expect(actions.read(`Bearer ${grant?.token}`, { limit: 25 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      actions.read(`Bearer ffst_${'A'.repeat(43)}`, { limit: 25 })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('discards a thread result when the grant is revoked during the read', async () => {
    const { actions, runtime, activate, readThread } = fixture();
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
    grant?.revoke();
    result.resolve({ status: 'OK', messages: [], nextAfter: null, hasMore: false });
    await expect(reading).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

function routingFixture() {
  const { ffWorkspaceId, ...binding } = fixture().binding;
  const workspaceLink = { projectId: 'project', workspaceId: ffWorkspaceId };
  const route = { ...binding, workspaceLink };
  const workspace = {
    origin: { ...workspaceLink, runId: binding.runId, workspaceState: 'LIVE' as const },
    workspaceStatus: 'READY',
  };
  const sessionOrigin = { runId: binding.runId, workspaceId: ffWorkspaceId, sessionId: 'session' };
  const readRouteForSession = vi.fn(async (sessionId: string) =>
    sessionId === sessionOrigin.sessionId ? route : null
  );
  const readRouteForRun = vi.fn(async (runId: string) =>
    runId === route.runId ? { ...route, workspaceLink: null } : null
  );
  const readWorkspaceOrigin = vi.fn(async () => workspace);
  const findSessionWorkspaceId = vi.fn(async () => ffWorkspaceId);
  const findSessionOrigin = vi.fn(async () => sessionOrigin);
  const reader = createSlackThreadBindingReader({
    readRouteForSession,
    readRouteForRun,
    readWorkspaceOrigin,
    findSessionWorkspaceId,
    findSessionOrigin,
  });
  return {
    reader,
    route,
    ffWorkspaceId,
    workspace,
    sessionOrigin,
    readRouteForSession,
    readRouteForRun,
    readWorkspaceOrigin,
    findSessionWorkspaceId,
    findSessionOrigin,
  };
}

describe('Slack thread workspace provenance', () => {
  it('uses the live READY workspace and exact retained workspace and session origins', async () => {
    const {
      reader,
      ffWorkspaceId,
      workspace,
      readRouteForSession,
      readWorkspaceOrigin,
      findSessionOrigin,
    } = routingFixture();
    await expect(reader.readCurrent('session')).resolves.toMatchObject({ ffWorkspaceId });
    expect(readRouteForSession).toHaveBeenCalledExactlyOnceWith('session');
    expect(readWorkspaceOrigin).toHaveBeenCalledWith(
      {
        projectId: 'project',
        workspaceId: ffWorkspaceId,
        originalSessionId: 'session',
      },
      undefined
    );
    expect(findSessionOrigin).toHaveBeenCalledWith('session', undefined);
    readWorkspaceOrigin.mockResolvedValue({ ...workspace, workspaceStatus: 'ARCHIVED' });
    await expect(reader.readCurrent('session')).resolves.toBeNull();
    readWorkspaceOrigin.mockResolvedValue({
      ...workspace,
      origin: { ...workspace.origin, runId: 'other-run' },
    });
    await expect(reader.readCurrent('session')).resolves.toBeNull();
    readWorkspaceOrigin.mockRejectedValueOnce(
      new ApplicationError('NOT_FOUND', 'Workspace origin mismatch')
    );
    await expect(reader.readCurrent('session')).resolves.toBeNull();
  });

  it('uses the same workspace and session authority inside an existing transaction', async () => {
    const {
      reader,
      route,
      ffWorkspaceId,
      findSessionWorkspaceId,
      findSessionOrigin,
      readWorkspaceOrigin,
    } = routingFixture();
    const tx = {} as Prisma.TransactionClient;

    await expect(reader.matchesLiveOrigin(route, 'session', tx)).resolves.toBe(true);
    expect(findSessionWorkspaceId).toHaveBeenCalledWith('session', tx);
    expect(findSessionOrigin).toHaveBeenCalledWith('session', tx);
    expect(readWorkspaceOrigin).toHaveBeenCalledWith(
      {
        projectId: 'project',
        workspaceId: ffWorkspaceId,
        originalSessionId: 'session',
      },
      tx
    );

    readWorkspaceOrigin.mockRejectedValueOnce(
      new ApplicationError('NOT_FOUND', 'Original session changed')
    );
    await expect(reader.matchesLiveOrigin(route, 'session', tx)).resolves.toBe(false);
  });

  it('rejects a session assigned elsewhere and a retained session origin with the wrong identity', async () => {
    const { reader, ffWorkspaceId, sessionOrigin, findSessionOrigin, findSessionWorkspaceId } =
      routingFixture();
    findSessionWorkspaceId.mockResolvedValue('other-workspace');
    await expect(reader.readCurrent('session')).resolves.toBeNull();
    findSessionWorkspaceId.mockResolvedValue(ffWorkspaceId);
    findSessionOrigin.mockResolvedValue({ ...sessionOrigin, sessionId: 'other-session' });
    await expect(reader.readCurrent('session')).resolves.toBeNull();
  });

  it('keeps a current run address available for outcome DMs before workspace creation', async () => {
    const { reader, route, readRouteForRun, readWorkspaceOrigin, findSessionOrigin } =
      routingFixture();
    await expect(reader.readCurrentForRun('run')).resolves.toMatchObject({
      runId: route.runId,
      reactorId: route.reactorId,
      ffWorkspaceId: null,
    });
    expect(readRouteForRun).toHaveBeenCalledExactlyOnceWith('run');
    expect(readWorkspaceOrigin).not.toHaveBeenCalled();
    expect(findSessionOrigin).not.toHaveBeenCalled();
  });

  it('does not reuse the route for a different session or run', async () => {
    const { reader, readWorkspaceOrigin, findSessionOrigin } = routingFixture();
    await expect(reader.readCurrent('unrelated-session')).resolves.toBeNull();
    await expect(reader.readCurrentForRun('unrelated-run')).resolves.toBeNull();
    expect(readWorkspaceOrigin).not.toHaveBeenCalled();
    expect(findSessionOrigin).not.toHaveBeenCalled();
  });
});
