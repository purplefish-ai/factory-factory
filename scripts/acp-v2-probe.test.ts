import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agent,
  client,
  type ClientContext,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type UpdateSessionNotification,
} from '@agentclientprotocol/sdk/experimental/v2';
import { expect, it, vi } from 'vitest';
import { negotiateAcpV2, probeAcpV2Process } from './acp-v2-probe';

const info = { name: 'scripted-v2-fixture', version: '1.0.0' };
const cwd = '/worktree';
const sessionId = 'root';
const childId = 'child';

async function withScriptedPeer(
  fixture: ReturnType<typeof agent>,
  updates: UpdateSessionNotification[],
  operation: (peer: ClientContext) => Promise<void>
) {
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const server = fixture.connect(ndJsonStream(toClient.writable, toAgent.readable));
  try {
    await client()
      .onNotification(methods.client.session.update, ({ params }) => {
        updates.push(params);
      })
      .connectWith(ndJsonStream(toAgent.writable, toClient.readable), operation);
  } finally {
    server.close();
    await server.closed;
  }
}

it('negotiates v2 and preserves distinct root and child replay boundaries', async () => {
  const updates: UpdateSessionNotification[] = [];
  const fixture = agent()
    .onRequest(methods.agent.initialize, ({ params }) => {
      expect(params.protocolVersion).toBe(2);
      return { protocolVersion: PROTOCOL_VERSION, info, capabilities: { session: {} } };
    })
    .onRequest(methods.agent.session.resume, async ({ params, client: peer }) => {
      expect(params.replayFrom).toEqual({ type: 'start' });
      const replay: UpdateSessionNotification[] = [
        { sessionId, update: { sessionUpdate: 'subagent_update', sessionId: childId } },
        {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'root-message',
            content: { type: 'text', text: 'Retained root message' },
          },
        },
        { sessionId, update: { sessionUpdate: 'replay_complete' } },
        {
          sessionId: childId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'child-message',
            content: { type: 'text', text: 'Retained child message' },
          },
        },
        { sessionId: childId, update: { sessionUpdate: 'replay_complete' } },
        {
          sessionId,
          update: {
            sessionUpdate: 'state_update',
            state: 'idle',
            background: [{ type: 'subagent', sessionId: childId }],
          },
        },
      ];
      for (const entry of replay) {
        await peer.notify(methods.client.session.update, entry);
      }
      return {};
    });
  await withScriptedPeer(fixture, updates, async (peer) => {
    await expect(negotiateAcpV2(peer)).resolves.toMatchObject({
      protocolVersion: 2,
      capabilities: { session: {} },
    });
    await peer.request(methods.agent.session.resume, {
      sessionId,
      cwd,
      replayFrom: { type: 'start' },
    });
    expect(updates.map(({ sessionId: id, update }) => [id, update.sessionUpdate])).toEqual([
      [sessionId, 'subagent_update'],
      [sessionId, 'agent_message_chunk'],
      [sessionId, 'replay_complete'],
      [childId, 'agent_message_chunk'],
      [childId, 'replay_complete'],
      [sessionId, 'state_update'],
    ]);
    expect(updates.at(-1)?.update).toMatchObject({
      state: 'idle',
      background: [{ type: 'subagent', sessionId: childId }],
    });
  });
});

it('accepts a prompt before foreground completion and deduplicates a same-key repeat', async () => {
  const updates: UpdateSessionNotification[] = [];
  const messageIds = new Map<string, string>();
  let completeForeground: (() => Promise<void>) | undefined;
  const fixture = agent()
    .onRequest(methods.agent.initialize, () => ({
      protocolVersion: PROTOCOL_VERSION,
      info,
      capabilities: { session: {} },
    }))
    .onRequest(methods.agent.session.new, () => ({ sessionId }))
    .onRequest(methods.agent.session.prompt, async ({ params, client: peer }) => {
      const key = params.idempotencyKey;
      const [content] = params.prompt;
      if (key == null || !content) {
        throw new Error('Fixture expects an idempotency key and prompt content');
      }
      const existing = messageIds.get(key);
      if (existing) {
        return { messageId: existing };
      }
      const messageId = 'accepted-message';
      messageIds.set(key, messageId);
      await peer.notify(methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: 'user_message_chunk', messageId, content },
      });
      await peer.notify(methods.client.session.update, {
        sessionId,
        update: { sessionUpdate: 'state_update', state: 'running', background: [] },
      });
      completeForeground = () =>
        peer.notify(methods.client.session.update, {
          sessionId,
          update: {
            sessionUpdate: 'state_update',
            state: 'idle',
            stopReason: 'end_turn',
            background: [],
          },
        });
      return { messageId };
    });

  await withScriptedPeer(fixture, updates, async (peer) => {
    await negotiateAcpV2(peer);
    const created = await peer.request(methods.agent.session.new, { cwd });
    const request = {
      sessionId: created.sessionId,
      idempotencyKey: 'scripted-submission',
      prompt: [{ type: 'text' as const, text: 'Synthetic prompt' }],
    };
    const accepted = await peer.request(methods.agent.session.prompt, request);
    expect(accepted.messageId).toBe('accepted-message');
    expect(updates.at(-1)?.update).toMatchObject({ state: 'running' });
    const repeated = await peer.request(methods.agent.session.prompt, request);
    expect(repeated).toEqual(accepted);
    const userUpdates = updates.filter(
      ({ update }) => update.sessionUpdate === 'user_message_chunk'
    );
    expect(userUpdates).toHaveLength(1);
    expect(userUpdates[0]?.update).toMatchObject({ messageId: accepted.messageId });
    if (!completeForeground) {
      throw new Error('Fixture did not begin foreground work');
    }
    await completeForeground();
    await vi.waitFor(() => {
      expect(updates.at(-1)?.update).toMatchObject({ state: 'idle', stopReason: 'end_turn' });
    });
  });
});

const fixtureProcess = `
  const { spawn } = require('node:child_process');
  const { writeFileSync } = require('node:fs');
  const { createInterface } = require('node:readline');

  const [outcome, pidFile] = process.argv.slice(1);
  const descendant = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 9000)'], {
    stdio: 'ignore'
  });
  writeFileSync(pidFile, String(descendant.pid));
  // The adapter stays alive even after stdin closes. A SIGTERM to just this
  // process would hang while its still-running descendant waits for a signal.
  process.on('SIGTERM', () => {
    if (descendant.signalCode || descendant.exitCode !== null) process.exit(0);
    descendant.once('exit', () => process.exit(0));
  });
  setTimeout(() => process.exit(0), 10000);
  if (outcome === 'error') {
    createInterface({ input: process.stdin }).once('line', (line) => {
      const { id } = JSON.parse(line);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: {
        code: -32603, message: 'Scripted initialization failure'
      } }) + '\\n');
    });
  }
`;

it.skipIf(process.platform === 'win32').each(['error', 'timeout'])(
  'drains the owned adapter group on initialization %s',
  async (outcome) => {
    const cwd = await mkdtemp(join(tmpdir(), 'ff-probe-cleanup-test-'));
    const pidFile = join(cwd, 'descendant');
    try {
      const proof = probeAcpV2Process({
        command: process.execPath,
        args: ['-e', fixtureProcess, outcome, pidFile],
        cwd,
        env: {},
        initializeTimeoutMs: 1500,
      });
      await expect(proof).rejects.toThrow(
        outcome === 'error' ? 'Scripted initialization failure' : 'ACP v2 initialize'
      );
      const descendant = Number(await readFile(pidFile, 'utf8'));
      expect(descendant).toBeGreaterThan(1);
      expect(() => process.kill(descendant, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  },
  12_000
);
