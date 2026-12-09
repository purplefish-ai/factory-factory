import { describe, expect, it, vi } from 'vitest';
import { ApplicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import type { setInactiveAcpSessionTitle } from '@/backend/services/session/service/acp/acp-session-title';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { SessionContext } from './session-context.service';
import { SessionLifecycleGate } from './session-lifecycle-gate';
import { SessionTitleSynchronizer } from './session-title-synchronizer';

function harness() {
  let current = unsafeCoerce<SessionContext>({
    workingDir: '/workspace',
    workspaceId: 'workspace',
    session: {
      id: 'app-session',
      workspaceId: 'workspace',
      name: 'Verify API',
      provider: 'CODEX',
      providerSessionId: 'sess_native-id',
      providerProjectPath: '/workspace',
      codexAccountId: 'account',
      claudeAccountId: null,
    },
  });
  const getBrowseClient = vi.fn<AcpRuntimeManager['getBrowseClient']>();
  const admission = new ApplicationUpdateAdmission();
  const gate = new SessionLifecycleGate({ isRuntimeStopInProgress: () => false });
  const setInactiveTitle = vi.fn<typeof setInactiveAcpSessionTitle>(async ({ assertCurrent }) => {
    await assertCurrent();
    return 'synced';
  });
  const resolveAccount = vi.fn(async () => ({
    codexAccountContext: {
      accountId: 'account',
      homeDir: '/account',
      sessionsDir: '/account/sessions',
      env: {},
    },
  }));
  const title = new SessionTitleSynchronizer({
    admission,
    context: { load: async () => current },
    runtime: { getBrowseClient, hasClientCreationOperation: () => false },
    gate,
    setInactiveTitle,
    resolveAccount,
  });
  const setSessionTitle = vi.fn(async () => ({ title: 'Verify API' }));
  const attachRuntime = ({
    accountId = 'account',
    titleCapability = {},
  }: { accountId?: string; titleCapability?: Record<string, never> | null } = {}) => {
    getBrowseClient.mockReturnValue(
      unsafeCoerce({
        provider: 'CODEX',
        providerSessionId: 'sess_native-id',
        providerBinding: { accountId, workingDir: '/workspace' },
        agentCapabilities: { sessionCapabilities: { title: titleCapability } },
        connection: { setSessionTitle },
      })
    );
  };
  return {
    title,
    admission,
    getBrowseClient,
    setSessionTitle,
    setInactiveTitle,
    attachRuntime,
    resolveAccount,
    gate,
    row: () => current.session,
    changeRow(update: Partial<SessionContext['session']>) {
      current = { ...current, session: { ...current.session, ...update } };
    },
  };
}

describe('SessionTitleSynchronizer', () => {
  it('sends set_title on the bound live runtime using the native session ID', async () => {
    const h = harness();
    h.attachRuntime();

    await expect(h.title.synchronize(h.row())).resolves.toBe('synced');
    expect(h.setSessionTitle).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'native-id',
      title: 'Verify API',
    });
    expect(h.setInactiveTitle).not.toHaveBeenCalled();
  });

  it('declines to rename on an older live adapter', async () => {
    const h = harness();
    h.attachRuntime({ titleCapability: null });

    await expect(h.title.synchronize(h.row())).resolves.toBe('unsupported');
    expect(h.setSessionTitle).not.toHaveBeenCalled();
    expect(h.setInactiveTitle).not.toHaveBeenCalled();
  });

  it('uses the persisted provider and account to update an inactive session', async () => {
    const h = harness();

    await expect(h.title.synchronize(h.row())).resolves.toBe('synced');
    expect(h.setInactiveTitle).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        provider: 'CODEX',
        providerSessionId: 'sess_native-id',
        cwd: '/workspace',
        codexAccountContext: expect.objectContaining({ accountId: 'account' }),
      })
    );
  });

  it('refuses a live connection started under a different account', async () => {
    const h = harness();
    h.attachRuntime({ accountId: 'previous-account' });

    await expect(h.title.synchronize(h.row())).resolves.toBe('failed');
    expect(h.setSessionTitle).not.toHaveBeenCalled();
    expect(h.setInactiveTitle).not.toHaveBeenCalled();
  });

  it('rechecks the stored account immediately before dispatch on a disposable connection', async () => {
    const h = harness();
    const write = vi.fn();
    h.setInactiveTitle.mockImplementationOnce(async ({ assertCurrent }) => {
      h.changeRow({ codexAccountId: 'replacement' });
      await assertCurrent();
      write();
      return 'synced';
    });

    await expect(h.title.synchronize(h.row())).resolves.toBe('skipped');
    expect(write).not.toHaveBeenCalled();
  });

  it('fences a title captured before a stop and subsequent restart', async () => {
    const h = harness();
    h.attachRuntime();
    h.resolveAccount.mockImplementationOnce(async () => {
      const stop = h.gate.reserveStop(h.row().id);
      stop?.release();
      return {
        codexAccountContext: { accountId: 'account', homeDir: '', sessionsDir: '', env: {} },
      };
    });

    await expect(h.title.synchronize(h.row())).resolves.toBe('failed');
    expect(h.setSessionTitle).not.toHaveBeenCalled();
  });

  it('rechecks a stop reserved just after the async live ownership check', async () => {
    const h = harness();
    h.attachRuntime();
    const handle = h.getBrowseClient('app-session');
    let reads = 0;
    h.getBrowseClient.mockImplementation(() => {
      if (++reads === 2) {
        queueMicrotask(() => {
          const stop = h.gate.reserveStop('app-session');
          stop?.release();
        });
      }
      return handle;
    });

    await expect(h.title.synchronize(h.row())).resolves.toBe('failed');
    expect(h.setSessionTitle).not.toHaveBeenCalled();
  });

  it('keeps a timed out native write serialized until it settles', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.attachRuntime();
      const lateReply = deferred<{ title: string }>();
      h.setSessionTitle.mockReturnValueOnce(lateReply.promise);

      const first = h.title.synchronize(h.row());
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(first).resolves.toBe('failed');
      expect(h.admission.tryClose(() => false)).toBe(false);

      h.changeRow({ name: 'Latest name' });
      const second = h.title.synchronize(h.row());
      await vi.advanceTimersByTimeAsync(0);
      expect(h.setSessionTitle).toHaveBeenCalledTimes(1);

      lateReply.resolve({ title: 'Verify API' });
      await expect(second).resolves.toBe('synced');
      expect(h.admission.tryClose(() => false)).toBe(true);
      expect(h.setSessionTitle).toHaveBeenNthCalledWith(2, {
        sessionId: 'native-id',
        title: 'Latest name',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
