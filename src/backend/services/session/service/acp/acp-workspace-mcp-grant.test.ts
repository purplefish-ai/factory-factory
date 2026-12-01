import { expect, it, vi } from 'vitest';
import { AcpClientFactory } from './acp-client-factory';
import { redactWorkspaceMcpOutput } from './acp-mcp-output';
import { AcpRuntimeManager } from './acp-runtime-manager';
import {
  defaultContext,
  defaultHandlers,
  defaultOptions,
  createTestProcessHandle,
  exitChildAfterSigterm,
  type MockChildProcess,
} from './acp-runtime-manager.test-helpers';
import type { WorkspaceMcpGrant } from './types';

const server = {
  name: 'factory-factory-child-workspace',
  command: 'node',
  args: ['workspace-mcp-server.js'],
  env: { ELECTRON_RUN_AS_NODE: '1' },
};

it('keeps one incarnation grant dormant across browse, promotion and active reuse', async () => {
  const manager = new AcpRuntimeManager();
  const handle = createTestProcessHandle();
  const mockCreate = vi.spyOn(AcpClientFactory.prototype, 'createClient').mockResolvedValue(handle);
  const revoke = vi.fn();
  const prepare = vi.fn(async (_runtime: { isActive(): boolean }) => ({
    token: 'fake-grant',
    environment: { FF_SLACK_THREAD_MCP_GRANT: 'fake-grant', FF_SLACK_THREAD_MCP_REPLY: '1' },
    revoke,
  }));
  manager.configureWorkspaceMcpGrant(prepare);
  const options = { ...defaultOptions(), mcpServers: [server], resumeProviderSessionId: 'stored' };
  const run = (overrides: Partial<typeof options> = {}) =>
    manager.getOrCreateClient(
      'session',
      { ...options, ...overrides },
      defaultHandlers(),
      defaultContext()
    );

  try {
    await run({ purpose: 'browse' });
    const runtime = prepare.mock.calls[0]?.[0];
    expect(runtime?.isActive()).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    expect(mockCreate.mock.calls[0]?.[0].options.mcpServers).toEqual([
      {
        ...server,
        env: {
          ...server.env,
          FF_SLACK_THREAD_MCP_GRANT: 'fake-grant',
          FF_SLACK_THREAD_MCP_REPLY: '1',
        },
      },
    ]);
    await Promise.all([run({ deferPromptReadiness: true }), run()]);
    expect(prepare).toHaveBeenCalledOnce();
    expect(mockCreate).toHaveBeenCalledOnce();
    expect(runtime?.isActive()).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    handle.completeConfiguration();
    expect(runtime?.isActive()).toBe(true);
    manager.beginShutdown();
    expect(runtime?.isActive()).toBe(false);
    exitChildAfterSigterm(handle.child as unknown as MockChildProcess);
    await manager.stopAllClients();
    expect(revoke).toHaveBeenCalledOnce();
  } finally {
    mockCreate.mockRestore();
  }
});

it('revokes a grant during startup failure and mints a new grant during actual replacement', async () => {
  const manager = new AcpRuntimeManager();
  const handle = createTestProcessHandle();
  const mockCreate = vi
    .spyOn(AcpClientFactory.prototype, 'createClient')
    .mockRejectedValueOnce(new Error('Provider start failed'))
    .mockResolvedValueOnce(handle);
  const revokes = [vi.fn(), vi.fn()];
  const prepare = vi
    .fn()
    .mockResolvedValueOnce({ token: 'grant-one', environment: {}, revoke: revokes[0] })
    .mockResolvedValueOnce({ token: 'grant-two', environment: {}, revoke: revokes[1] });
  manager.configureWorkspaceMcpGrant(prepare);
  const options = { ...defaultOptions(), mcpServers: [server] };
  const run = () =>
    manager.getOrCreateClient('session', options, defaultHandlers(), defaultContext());

  try {
    await expect(run()).rejects.toThrow('Provider start failed');
    expect(revokes[0]).toHaveBeenCalledOnce();
    await expect(run()).resolves.toBe(handle);
    expect(prepare.mock.calls[0]?.[0].incarnationId).not.toBe(
      prepare.mock.calls[1]?.[0].incarnationId
    );
    expect(prepare.mock.calls[0]?.[0].isActive()).toBe(false);
    expect(prepare.mock.calls[1]?.[0].isActive()).toBe(true);
    exitChildAfterSigterm(handle.child as unknown as MockChildProcess);
    await manager.stopAllClients();
    expect(revokes[1]).toHaveBeenCalledOnce();
  } finally {
    mockCreate.mockRestore();
  }
});

it('starts the runtime with ordinary workspace tools when optional grant lookup fails', async () => {
  const manager = new AcpRuntimeManager();
  const handle = createTestProcessHandle();
  const mockCreate = vi.spyOn(AcpClientFactory.prototype, 'createClient').mockResolvedValue(handle);
  const prepare = vi.fn().mockRejectedValue(new Error('Database lookup failed'));
  manager.configureWorkspaceMcpGrant(prepare);

  try {
    await expect(
      manager.getOrCreateClient(
        'session',
        { ...defaultOptions(), mcpServers: [server] },
        defaultHandlers(),
        defaultContext()
      )
    ).resolves.toBe(handle);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'session' })
    );
    expect(mockCreate.mock.calls[0]?.[0].options.mcpServers).toEqual([server]);
    expect(mockCreate.mock.calls[0]?.[0].workspaceMcpSecret).toBeUndefined();
  } finally {
    exitChildAfterSigterm(handle.child as unknown as MockChildProcess);
    await manager.stopAllClients();
    mockCreate.mockRestore();
  }
});

it('retains the shutdown fence and revokes a grant delivered after cancellation', async () => {
  const manager = new AcpRuntimeManager();
  const mockCreate = vi.spyOn(AcpClientFactory.prototype, 'createClient');
  const enteredLookup = Promise.withResolvers<void>();
  const completion = Promise.withResolvers<WorkspaceMcpGrant>();
  manager.configureWorkspaceMcpGrant(() => {
    enteredLookup.resolve();
    return completion.promise;
  });

  try {
    const creation = manager.getOrCreateClient(
      'session',
      { ...defaultOptions(), mcpServers: [server] },
      defaultHandlers(),
      defaultContext()
    );
    const rejected = expect(creation).rejects.toThrow('shutting down');
    await enteredLookup.promise;
    manager.beginShutdown();
    await rejected;
    const revoke = vi.fn();
    completion.resolve({ token: 'late-grant', environment: {}, revoke });
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledOnce());
    expect(mockCreate).not.toHaveBeenCalled();
  } finally {
    mockCreate.mockRestore();
  }
});

it('redacts a credential split across provider output chunks', async () => {
  const token = 'grant-one';
  const encoder = new TextEncoder();
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"diagnostic":"grant-'));
      controller.enqueue(encoder.encode('one"}\npartial grant-one'));
      controller.close();
    },
  });
  await expect(new Response(redactWorkspaceMcpOutput(input, token)).text()).resolves.toBe(
    '{"diagnostic":"[redacted]"}\npartial [redacted]'
  );
});
