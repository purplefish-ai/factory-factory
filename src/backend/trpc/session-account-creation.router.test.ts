import { describe, expect, it, vi } from 'vitest';
import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { createFakeApplicationGraph } from '@/test-utils/application-graph';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { sessionRouter } from './session.trpc';
import type { RequestTrustInfo } from './trpc';

function setup(requestTrust: RequestTrustInfo) {
  const graph = createFakeApplicationGraph('session-account-creation');
  const create = vi.fn().mockResolvedValue({ outcome: 'created', session: { id: 'created' } });
  const findInitial = vi.fn().mockResolvedValue(null);
  const resolveSessionProvider = vi.fn().mockResolvedValue('CODEX');
  const start = vi.fn().mockResolvedValue(undefined);
  const caller = sessionRouter.createCaller({
    requestTrust,
    appContext: {
      ...graph,
      services: {
        ...graph.services,
        configService: unsafeCoerce({
          getMaxSessionsPerWorkspace: () => 3,
          getCorsConfig: () => ({
            allowedOrigins: ['http://localhost:3000'],
            trustedLocalCidrs: [],
            disableCorsChecks: false,
          }),
        }),
        sessionProviderResolverService: unsafeCoerce({
          resolveSessionProvider,
        }),
        cliHealthService: unsafeCoerce({
          checkHealth: async () => ({
            claude: { isInstalled: true },
            codex: { isInstalled: true, isAuthenticated: true },
          }),
        }),
        sessionDataService: unsafeCoerce({
          createAgentSessionWithinWorkspaceLimit: create,
          findInitialSession: findInitial,
          findAgentSessionById: vi.fn(),
        }),
        sessionLifecycleService: unsafeCoerce({ startSession: start }),
      },
    },
  });
  return { caller, create, start, findInitial, resolveSessionProvider };
}

describe('account-bound session creation trust', () => {
  it.each([
    { isLocal: false, remoteAddress: '203.0.113.2' },
    { isLocal: true, remoteAddress: '127.0.0.1', origin: 'https://untrusted.example' },
  ])('rejects explicit account selection in both public mutations (%j)', async (trust) => {
    const { caller, create } = setup(trust);
    const input = { workspaceId: 'w', workflow: 'followup', codexAccountId: 'managed' };
    await expect(caller.createSession(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.createAndStartSession(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(create).not.toHaveBeenCalled();
  });
  it('preserves Auto creation for untrusted HTTP callers', async () => {
    const { caller, create } = setup({ isLocal: false, remoteAddress: '203.0.113.2' });
    await expect(caller.createSession({ workspaceId: 'w', workflow: 'followup' })).resolves.toEqual(
      { id: 'created' }
    );
    expect(create).toHaveBeenCalledOnce();
  });
  it('accepts an explicit account from a local browser with an allowed origin', async () => {
    const { caller, create } = setup({
      isLocal: true,
      remoteAddress: '127.0.0.1',
      origin: 'http://localhost:3000',
    });
    await expect(
      caller.createSession({ workspaceId: 'w', workflow: 'followup', codexAccountId: 'managed' })
    ).resolves.toEqual({ id: 'created' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ codexAccountId: 'managed' }));
  });
});

it('counts pending session inserts and rejects new session creation while preparing an update', async () => {
  const { caller, create } = setup({ isLocal: true, remoteAddress: '127.0.0.1' });
  const input = { workspaceId: 'w', workflow: 'followup' };
  const insertStarted = deferred();
  const insert = deferred<unknown>();
  create.mockImplementationOnce(() => {
    insertStarted.resolve();
    return insert.promise;
  });
  const creating = caller.createSession(input);
  await insertStarted.promise;
  expect(create).toHaveBeenCalledOnce();
  expect(applicationUpdateAdmission.tryClose(() => false)).toBe(false);
  insert.resolve({ outcome: 'created', session: { id: 'created' } });
  await creating;
  expect(applicationUpdateAdmission.tryClose(() => false)).toBe(true);
  try {
    await expect(caller.createSession(input)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(caller.createAndStartSession(input)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(create).toHaveBeenCalledOnce();
  } finally {
    applicationUpdateAdmission.release();
  }
});

it('keeps the startup default for bare creation', async () => {
  const { caller, start } = setup({ isLocal: true, remoteAddress: '127.0.0.1' });
  await caller.createAndStartSession({ workspaceId: 'w', workflow: 'followup' });
  expect(start).toHaveBeenCalledWith('created', { initialPrompt: undefined });
});

it('never restarts a duplicated initial submission', async () => {
  const { caller, start, create } = setup({ isLocal: true, remoteAddress: '127.0.0.1' });
  const initialSubmissionId = 'd479b366-092b-43c9-b673-04e06e1b623b';
  create.mockResolvedValue({ outcome: 'created', session: { id: 'existing' }, duplicate: true });
  const session = await caller.createAndStartSession({
    workspaceId: 'w',
    workflow: 'followup',
    initialMessage: 'once',
    initialSubmissionId,
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      initialRequest: { id: initialSubmissionId, digest: expect.any(String) },
    })
  );
  expect(start).not.toHaveBeenCalled();
  expect(session.id).toEqual('existing');
});

it('fingerprints original initial text and launch settings before resolving defaults', async () => {
  const { caller, create } = setup({ isLocal: true, remoteAddress: '127.0.0.1' });
  const input = {
    workspaceId: 'w',
    workflow: 'followup',
    initialMessage: 'once',
    initialSubmissionId: 'd479b366-092b-43c9-b673-04e06e1b623b',
  };
  await caller.createSession(input);
  await caller.createSession({ ...input, initialMessage: ' once ' });
  await caller.createSession({ ...input, initialMessage: 'other' });
  await caller.createSession({ ...input, model: 'other' });
  const [first, retry, changedText, changedSettings] = create.mock.calls.map(
    ([request]) => request.initialRequest.digest
  );
  expect(first).toBe(retry);
  expect(first).not.toBe(changedText);
  expect(first).not.toBe(changedSettings);
  await expect(caller.createSession({ ...input, initialMessage: ' ' })).rejects.toThrow(
    /requires an initial message/
  );
});

it('returns an earlier creation even if the current provider is unavailable', async () => {
  const { caller, create, start, findInitial, resolveSessionProvider } = setup({
    isLocal: true,
    remoteAddress: '127.0.0.1',
  });
  findInitial.mockResolvedValue({ id: 'original' });
  resolveSessionProvider.mockRejectedValue(new Error('unavailable'));
  const session = await caller.createAndStartSession({
    workspaceId: 'w',
    workflow: 'followup',
    initialMessage: 'once',
    initialSubmissionId: 'd479b366-092b-43c9-b673-04e06e1b623b',
  });
  expect(session.id).toBe('original');
  expect(create).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  expect(resolveSessionProvider).not.toHaveBeenCalled();
});
