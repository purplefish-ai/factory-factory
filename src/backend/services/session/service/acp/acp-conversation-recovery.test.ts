import { beforeEach, expect, it, vi } from 'vitest';
import {
  AcpClientFactory,
  createMockChildProcess,
  createParams,
  defaultOptions,
  mocks,
  resetAcpClientFactoryMocks,
  setupSuccessfulSpawn,
} from './acp-client-factory.test-harness';
import { MissingConversationError } from './acp-runtime-errors';

beforeEach(() => resetAcpClientFactoryMocks());

function restore(permission: 'requested' | 'unused' | null, error: unknown, strict = false) {
  const factory = new AcpClientFactory();
  factory.configureDataOwner({
    id: 'owner',
    assertCurrent: vi.fn(),
    requiresExistingConversation: async () => true,
    checkReplacement: async () => (permission ? { reason: permission, revision: 7 } : null),
    ensureExclusive: async () => 'available',
    preparePrompt: async () => () => undefined,
    reserve: async () => ({ register: vi.fn(), release: vi.fn() }),
  });
  setupSuccessfulSpawn(createMockChildProcess({ exitAfterSigterm: true }), { loadSession: true });
  mocks.loadSession.mockRejectedValue(error);
  return factory.createClient(
    createParams({
      options: defaultOptions({
        resumeProviderSessionId: 'old',
        resumePolicy: strict ? 'require_existing' : 'allow_fallback',
      }),
    })
  );
}

const missing = { code: -32_002, data: { sessionId: 'old' }, message: 'Resource not found' };

it('replaces only a confirmed unused, missing conversation', async () => {
  const handle = await restore('unused', missing);
  expect(handle.sessionCreationOutcome).toEqual({
    kind: 'resume_fallback',
    previousProviderSessionId: 'old',
    reason: 'unused',
    replacementRevision: 7,
  });
  expect(mocks.loadSession).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: 'old' })
  );
  expect(mocks.loadSession).toHaveBeenCalledBefore(mocks.newSession);
  expect(mocks.newSession).toHaveBeenCalledOnce();
});

it('honors explicit replacement without loading the old session', async () => {
  await restore('requested', missing);
  expect(mocks.loadSession).not.toHaveBeenCalled();
  expect(mocks.newSession).toHaveBeenCalledOnce();
});

it.each([null, 'unused'] as const)(
  'pauses missing history when replacement is forbidden (%s)',
  async (permission) => {
    const result = restore(permission, missing, !!permission);
    await expect(result).rejects.toBeInstanceOf(MissingConversationError);
    await expect(result).rejects.toMatchObject({
      name: 'MissingConversationError',
      cause: missing,
    });
    expect(mocks.newSession).not.toHaveBeenCalled();
  }
);

it.each([
  new Error('network down'),
  { ...missing, data: { sessionId: 'different' } },
  { ...missing, data: { sessionId: 'old', reason: 'thread_active_writer' } },
])('does not replace on unrelated load failures', async (error) => {
  await expect(restore('unused', error)).rejects.toThrow();
  expect(mocks.newSession).not.toHaveBeenCalled();
});
