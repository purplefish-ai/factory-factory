import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  getCachedCommands: vi.fn(),
  emitDelta: vi.fn(),
}));
vi.mock('@/backend/services/session/resources/agent-session.accessor', () => ({
  agentSessionAccessor: { findById: mocks.findById },
}));
vi.mock('@/backend/services/session/service/data/session-provider-history-hydrator', () => ({
  hydrateProviderHistoryIfNeeded: vi.fn(),
}));
vi.mock('@/backend/services/session/service/composition/session-core-services', () => ({
  sessionLifecycleService: { getRuntimeSnapshot: () => ({ processState: 'stopped' }) },
  sessionLifecycleEventService: { hydrate: vi.fn() },
  sessionConfigService: {
    reader: {
      getSessionConfigProjection: async () => ({
        currentProjection: () => ({ capabilities: EMPTY_CHAT_BAR_CAPABILITIES, configOptions: [] }),
      }),
    },
  },
}));
vi.mock('@/backend/services/session/service/store/session-domain.service', () => ({
  sessionDomainService: {
    getTranscriptSnapshot: () => [],
    prepareLoad: (_id: string, runtime: unknown) => ({ replayEvents: [], sessionRuntime: runtime }),
    finishLoad: vi.fn(),
    emitDelta: mocks.emitDelta,
    consumeInitialMessage: () => null,
  },
}));
vi.mock('@/backend/services/session/service/store/slash-command-cache.service', () => ({
  slashCommandCacheService: { getCachedCommands: mocks.getCachedCommands },
}));
import { createLoadSessionTestHandler } from './load-session.test-helpers';

it('merges scoped cached commands against complete workspace disk namespaces', async () => {
  const worktreePath = mkdtempSync(join(tmpdir(), 'ff-scoped-cache-merge-'));
  try {
    const commandsPath = join(worktreePath, '.claude', 'commands');
    mkdirSync(join(commandsPath, 'user'), { recursive: true });
    writeFileSync(join(commandsPath, 'deploy.md'), '---\ndescription: Workspace deploy\n---\n');
    writeFileSync(
      join(commandsPath, 'user', 'deploy.md'),
      '---\ndescription: Namespaced deploy\n---\n'
    );
    mocks.findById.mockResolvedValue({
      provider: 'CLAUDE',
      status: 'IDLE',
      workspace: { status: 'READY', worktreePath },
    });
    mocks.getCachedCommands.mockResolvedValue([
      { name: '/user:deploy', description: 'Global root deploy' },
      { name: '/user:user:deploy', description: 'Global namespaced deploy' },
      { name: '/user:inspect', description: 'Global inspect' },
      { name: '/project:foreign', description: 'Foreign project command' },
    ]);
    const handler = createLoadSessionTestHandler({
      tryDispatchNextMessage: vi.fn(),
    });
    await handler({
      sessionId: 'session-1',
      message: { type: 'load_session' },
    });
    const update = mocks.emitDelta.mock.calls.find(
      ([, event]) => event.type === 'slash_commands'
    )?.[1];
    expect(
      update?.slashCommands.sort((a: { name: string }, b: { name: string }) =>
        a.name.localeCompare(b.name)
      )
    ).toEqual([
      { name: '/user:inspect', description: 'Global inspect' },
      { name: 'deploy', description: 'Workspace deploy' },
      { name: 'user:deploy', description: 'Namespaced deploy' },
    ]);
  } finally {
    rmSync(worktreePath, { recursive: true, force: true });
  }
});

it('never reuses provider-global Codex skills when opening another saved account', async () => {
  mocks.getCachedCommands.mockClear();
  mocks.emitDelta.mockClear();
  mocks.findById.mockResolvedValue({
    provider: 'CODEX',
    codexAccountId: 'account-b',
    status: 'IDLE',
    workspace: { status: 'READY', worktreePath: '/work' },
  });
  mocks.getCachedCommands.mockResolvedValue([
    { name: '/account-a-skill', description: 'Private account A' },
  ]);
  const handler = createLoadSessionTestHandler({ tryDispatchNextMessage: vi.fn() });
  await handler({ sessionId: 'account-b-session', message: { type: 'load_session' } });
  expect(mocks.getCachedCommands).not.toHaveBeenCalled();
  expect(mocks.emitDelta).toHaveBeenCalledWith('account-b-session', {
    type: 'slash_commands',
    slashCommands: [],
  });
});
