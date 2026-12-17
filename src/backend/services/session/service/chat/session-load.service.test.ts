import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RetainedStoreClaim } from '@/backend/services/session/service/store/session-store-retention';
import type { ChatMessage, SessionDeltaEvent } from '@/shared/acp-protocol';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { SessionLoadService, type SessionLoadDependencies } from './session-load.service';

const stopped: SessionRuntimeState = {
  phase: 'idle',
  processState: 'stopped',
  activity: 'IDLE',
  updatedAt: '2026-10-27T12:00:00.000Z',
};

function setup() {
  const calls: string[] = [];
  const deltas: SessionDeltaEvent[] = [];
  let transcript: ChatMessage[] = [];
  let runtime = stopped;
  let exists = true;
  let claim: RetainedStoreClaim | undefined;
  const deps: SessionLoadDependencies = {
    findSession: async () =>
      exists
        ? {
            provider: 'CODEX',
            providerSessionId: null,
            providerMetadata: null,
            status: 'IDLE',
            workspace: { status: 'READY', worktreePath: '/tmp/worktree' },
          }
        : null,
    hydrateProviderHistory: () => {
      calls.push('history');
      return Promise.resolve();
    },
    hydrateLifecycleEvents: () => {
      calls.push('lifecycle');
      return Promise.resolve();
    },
    getRuntimeSnapshot: () => runtime,
    domain: {
      claimRetainedStore: () => {
        const claimed = claim;
        claim = undefined;
        return claimed;
      },
      finishLoad: () => {
        calls.push('runtime');
      },
      getTranscriptSnapshot: vi.fn(() => transcript),
      replaceTranscript: (_id, next) => {
        calls.push('recover');
        transcript = next;
      },
      prepareLoad: () => {
        calls.push('prepare');
        return { replayEvents: [], sessionRuntime: runtime };
      },
      emitDelta: (_id, event) => {
        calls.push(event.type);
        deltas.push(event);
      },
    },
    config: {
      getSessionConfigProjection: () => {
        calls.push('projection');
        return Promise.resolve({
          currentProjection: () => ({
            capabilities: EMPTY_CHAT_BAR_CAPABILITIES,
            configOptions: [],
          }),
        });
      },
    },
    getCachedCommands: () => {
      calls.push('commands');
      return Promise.resolve([]);
    },
    projectQueue: vi.fn(async () => undefined),
  };
  return {
    service: new SessionLoadService(deps),
    deps,
    calls,
    deltas,
    setTranscript: (next: ChatMessage[]) => {
      transcript = next;
    },
    getTranscript: () => transcript,
    setRuntime: (next: SessionRuntimeState) => {
      runtime = next;
    },
    removeSession: () => {
      exists = false;
    },
    retain: (historyFile: RetainedStoreClaim['historyFile']) => {
      claim = {
        historyFile,
        discard: () => {
          calls.push('discard');
        },
      };
    },
  };
}

const alive: SessionRuntimeState = { ...stopped, processState: 'alive' };
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function historyFile() {
  const directory = await mkdtemp(join(tmpdir(), 'ff-load-history-'));
  directories.push(directory);
  const filePath = join(directory, 'history.jsonl');
  await writeFile(filePath, '{}\n');
  const stats = await stat(filePath);
  return { filePath, size: stats.size, mtimeMs: stats.mtimeMs, ino: stats.ino };
}

describe('loading a store retained after its last viewer left', () => {
  it('keeps it when its history file is unchanged', async () => {
    const test = setup();
    test.retain(await historyFile());
    await test.service.prepareLoad({ sessionId: 's1' });
    expect(test.calls).toEqual(['history', 'lifecycle']);
  });

  it.each([
    ['changed', { size: 999 }],
    ['vanished', { filePath: '/nonexistent/history.jsonl' }],
  ])('discards it before hydrating when its history file %s', async (_case, change) => {
    const test = setup();
    test.retain({ ...(await historyFile()), ...change });
    await test.service.prepareLoad({ sessionId: 's1' });
    expect(test.calls).toEqual(['discard', 'history', 'lifecycle']);
  });

  it('discards it when hydration could not identify the file it read', async () => {
    const test = setup();
    test.retain(undefined);
    await test.service.prepareLoad({ sessionId: 's1' });
    expect(test.calls).toEqual(['discard', 'history', 'lifecycle']);
  });

  it('leaves its countdown running when the session is not found', async () => {
    const test = setup();
    const claim = vi.spyOn(test.deps.domain, 'claimRetainedStore');
    test.retain(await historyFile());
    test.removeSession();
    await test.service.prepareLoad({ sessionId: 's1' });
    expect(claim).not.toHaveBeenCalled();
  });

  it('leaves it alone while its runtime is alive', async () => {
    const test = setup();
    test.setRuntime(alive);
    test.retain({ ...(await historyFile()), size: 999 });
    await test.service.prepareLoad({ sessionId: 's1' });
    expect(test.calls).toEqual(['history', 'lifecycle']);
  });

  it('holds a concurrent load until the check has settled', async () => {
    const test = setup();
    test.retain({ ...(await historyFile()), size: 999 });
    await Promise.all([
      test.service.prepareLoad({ sessionId: 's1', loadRequestId: 'claims' }),
      test.service.prepareLoad({ sessionId: 's1', loadRequestId: 'joins' }),
    ]);
    expect(test.calls[0]).toBe('discard');
    expect(test.calls.filter((call) => call === 'history')).toHaveLength(2);
  });
});

describe('SessionLoadService', () => {
  it('browses older history without configuration, runtime publication, or initial dispatch', async () => {
    const test = setup();
    test.setTranscript([
      { id: 'first', source: 'user', text: 'Hello', order: 0, timestamp: stopped.updatedAt },
      { id: 'next', source: 'user', text: 'Next', order: 1, timestamp: stopped.updatedAt },
    ]);
    expect(
      await test.service.readTranscriptPage({ sessionId: 's', beforeMessageId: 'next' })
    ).toEqual({ messages: [test.getTranscript()[0]], hasMore: false });
    expect(test.calls).toEqual([]);
    expect(test.deltas).toEqual([]);
  });

  it('rejects a missing history session before creating an empty store', async () => {
    const test = setup();
    test.removeSession();
    await expect(
      test.service.readTranscriptPage({ sessionId: 'missing', beforeMessageId: 'cursor' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(test.deps.domain.getTranscriptSnapshot).not.toHaveBeenCalled();
    expect(test.calls).toEqual([]);
  });

  it('returns a typed missing-session error without hydration or activation', async () => {
    const test = setup();
    test.removeSession();
    expect(
      await test.service.prepareLoad({ sessionId: 'missing', loadRequestId: 'load-1' })
    ).toEqual({
      status: 'error',
      outcome: { replies: [{ type: 'error', error: { kind: 'session_not_found' } }] },
    });
    expect(test.calls).toEqual([]);
  });

  it('hydrates history then lifecycle and returns replay data before configuration or activation', async () => {
    const test = setup();
    const prepared = await test.service.prepareLoad({ sessionId: 's1', loadRequestId: 'load-1' });
    expect(prepared).toMatchObject({
      status: 'ready',
      sessionId: 's1',
      loadRequestId: 'load-1',
    });
    expect(test.calls).toEqual(['history', 'lifecycle']);
    if (prepared.status !== 'ready') {
      throw new Error('Expected a ready session');
    }
    test.service.captureReplay(prepared);
    await test.service.completeLoad(prepared);
    expect(test.calls).toEqual([
      'history',
      'lifecycle',
      'prepare',
      'runtime',
      'projection',
      'chat_capabilities',
      'slash_commands',
    ]);
    expect(test.deps.projectQueue).toHaveBeenCalledExactlyOnceWith('s1');
  });

  it('recovers interrupted tools before replay preparation only when stopped', async () => {
    const test = setup();
    const interrupted: ChatMessage = {
      id: 'tool',
      source: 'agent',
      order: 0,
      timestamp: '2026-10-27T11:59:00.000Z',
      message: {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: {
            type: 'tool_use',
            id: 'call-1',
            name: 'exec_command',
            input: { cmd: 'pwd' },
          },
        },
      },
    };
    test.setTranscript([interrupted]);
    const prepared = await test.service.prepareLoad({ sessionId: 's1' });
    if (prepared.status !== 'ready') {
      throw new Error('Expected ready session');
    }
    test.service.captureReplay(prepared);
    expect(test.calls).toEqual(['history', 'lifecycle', 'recover', 'prepare']);
    expect(test.getTranscript()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.objectContaining({
            type: 'user',
            message: expect.objectContaining({
              content: [
                expect.objectContaining({
                  type: 'tool_result',
                  tool_use_id: 'call-1',
                  is_error: true,
                }),
              ],
            }),
          }),
        }),
      ])
    );
    test.calls.length = 0;
    test.setTranscript([interrupted]);
    test.setRuntime({ ...stopped, phase: 'running', processState: 'alive', activity: 'WORKING' });
    const running = await test.service.prepareLoad({ sessionId: 's1' });
    if (running.status !== 'ready') {
      throw new Error('Expected ready session');
    }
    test.service.captureReplay(running);
    expect(test.calls).toEqual(['history', 'lifecycle', 'prepare']);
    expect(test.getTranscript()).toEqual([interrupted]);
  });

  it('projects the durable queue on each load without authorizing delivery', async () => {
    const test = setup();
    for (let i = 0; i < 2; i++) {
      const prepared = await test.service.prepareLoad({ sessionId: 's1' });
      if (prepared.status !== 'ready') {
        throw new Error('Expected ready session');
      }
      test.service.captureReplay(prepared);
      await test.service.completeLoad(prepared);
    }
    expect(test.deps.projectQueue).toHaveBeenCalledTimes(2);
    expect(test.deltas.map((event) => event.type)).not.toContain('message_state_changed');
  });

  it('leaves activation untouched when projection lookup fails', async () => {
    const test = setup();
    test.deps.config.getSessionConfigProjection = () => Promise.reject(new Error('catalog failed'));
    const prepared = await test.service.prepareLoad({ sessionId: 's1' });
    if (prepared.status !== 'ready') {
      throw new Error('Expected ready session');
    }
    await expect(test.service.completeLoad(prepared)).rejects.toThrow('catalog failed');
  });
  it('publishes confirmed options between capabilities and commands', async () => {
    const test = setup();
    const emit = test.deps.domain.emitDelta;
    test.deps.domain.emitDelta = (id, event) => {
      emit(id, event);
      if (event.type === 'chat_capabilities') {
        queueMicrotask(() => test.calls.push('interleaved'));
      }
    };
    test.deps.config.getSessionConfigProjection = async () => ({
      currentProjection: () => ({
        capabilities: EMPTY_CHAT_BAR_CAPABILITIES,
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            currentValue: 'chosen',
            options: [{ value: 'chosen', name: 'Chosen' }],
          },
        ],
      }),
    });
    const prepared = await test.service.prepareLoad({ sessionId: 's1' });
    if (prepared.status !== 'ready') {
      throw new Error('Expected ready session');
    }
    await test.service.completeLoad(prepared);
    expect(test.deltas.map((event) => event.type)).toEqual([
      'chat_capabilities',
      'config_options_update',
      'slash_commands',
    ]);
    expect(test.calls.indexOf('config_options_update')).toBeLessThan(
      test.calls.indexOf('interleaved')
    );
    expect(test.deltas[1]).toEqual({
      type: 'config_options_update',
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          currentValue: 'chosen',
          options: [{ value: 'chosen', name: 'Chosen' }],
        },
      ],
    });
  });

  it('does not prepare replay or project the queue when hydration fails', async () => {
    const test = setup();
    test.deps.hydrateLifecycleEvents = () => Promise.reject(new Error('lifecycle unavailable'));
    await expect(test.service.prepareLoad({ sessionId: 's1' })).rejects.toThrow(
      'lifecycle unavailable'
    );
    expect(test.calls).toEqual(['history']);
    expect(test.deps.projectQueue).not.toHaveBeenCalled();
  });
  it('keeps hydrated history available and retries a failed projection on the next load', async () => {
    const test = setup();
    vi.mocked(test.deps.projectQueue).mockRejectedValueOnce(new Error('read failed'));
    for (let i = 0; i < 2; i++) {
      await expect(test.service.prepareLoad({ sessionId: 's1' })).resolves.toMatchObject({
        status: 'ready',
      });
    }
    expect(test.deps.projectQueue).toHaveBeenCalledTimes(2);
  });
  it('captures current runtime after microtask updates during async preparation', async () => {
    const test = setup();
    const prepared = await test.service.prepareLoad({ sessionId: 's1' });
    if (prepared.status !== 'ready') {
      throw new Error('Expected ready session');
    }
    const running = {
      ...stopped,
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
    } as const;
    await Promise.resolve().then(() => test.setRuntime(running));
    expect(test.service.captureReplay(prepared).sessionRuntime).toEqual(running);
    expect(test.calls).toEqual(['history', 'lifecycle', 'prepare']);
  });
});
