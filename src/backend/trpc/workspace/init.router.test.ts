import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFindByIdWithProject = vi.hoisted(() => vi.fn());
const mockFindById = vi.hoisted(() => vi.fn());
const mockFindInitStatus = vi.hoisted(() => vi.fn());
const mockMarkReadyWithWarning = vi.hoisted(() => vi.fn());
const mockMarkReady = vi.hoisted(() => vi.fn());
const mockResetToNew = vi.hoisted(() => vi.fn());
const mockStartProvisioning = vi.hoisted(() => vi.fn());
const mockStartProvisioningFromReady = vi.hoisted(() => vi.fn());
const mockGetInitMode = vi.hoisted(() => vi.fn());
const mockSetInitMode = vi.hoisted(() => vi.fn());
const mockGetWorkspaceInitPolicy = vi.hoisted(() => vi.fn());
const mockInitializeWorkspaceWorktree = vi.hoisted(() => vi.fn());
const mockRetryQueuedDispatchAfterWorkspaceReady = vi.hoisted(() => vi.fn());
const mockExecuteStartupScriptPipeline = vi.hoisted(() => vi.fn());
const mockReadConfig = vi.hoisted(() => vi.fn());
const mockGetQueuePosition = vi.hoisted(() => vi.fn());
const mockAcquireSlot = vi.hoisted(() => vi.fn());
const mockEndSlotExpectation = vi.hoisted(() => vi.fn());
const mockReleaseSlot = vi.hoisted(() => vi.fn());

vi.mock('@/backend/services/workspace', () => ({
  getWorkspaceInitPolicy: (...args: unknown[]) => mockGetWorkspaceInitPolicy(...args),
}));

import { workspaceInitRouter } from './init.trpc';

function createCaller(requestTrust?: {
  remoteAddress?: string;
  origin?: string;
  isLocal: boolean;
}) {
  return workspaceInitRouter.createCaller({
    requestTrust,
    appContext: {
      services: {
        enqueueWorkspaceInitializationTask: (_id: string, task: () => Promise<unknown>) => task(),
        captureWorkspaceRetryGuard: () => Promise.resolve(undefined),
        readWorkspaceRetryAvailability: () => Promise.resolve({ status: 'AVAILABLE' }),
        configService: {
          getCorsConfig: () => ({
            allowedOrigins: ['http://localhost:3000', 'http://localhost:3001'],
          }),
        },
        createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
        workspaceDataService: {
          findByIdWithProject: (...args: unknown[]) => mockFindByIdWithProject(...args),
          findById: (...args: unknown[]) => mockFindById(...args),
          findInitStatus: (...args: unknown[]) => mockFindInitStatus(...args),
        },
        workspaceStateMachine: {
          markReadyWithWarning: (...args: unknown[]) => mockMarkReadyWithWarning(...args),
          markReady: (...args: unknown[]) => mockMarkReady(...args),
          resetToNew: (...args: unknown[]) => mockResetToNew(...args),
          startProvisioning: (...args: unknown[]) => mockStartProvisioning(...args),
          startProvisioningFromReady: (...args: unknown[]) =>
            mockStartProvisioningFromReady(...args),
        },
        worktreeLifecycleService: {
          getInitMode: (...args: unknown[]) => mockGetInitMode(...args),
          setInitMode: (...args: unknown[]) => mockSetInitMode(...args),
        },
        initializeWorkspaceWorktree: (...args: unknown[]) =>
          mockInitializeWorkspaceWorktree(...args),
        retryQueuedDispatchAfterWorkspaceReady: (...args: unknown[]) =>
          mockRetryQueuedDispatchAfterWorkspaceReady(...args),
        executeStartupScriptPipeline: (...args: unknown[]) =>
          mockExecuteStartupScriptPipeline(...args),
        factoryConfigService: { readConfig: (...args: unknown[]) => mockReadConfig(...args) },
        getWorkspaceInitQueuePosition: (id: string) => mockGetQueuePosition(id),
        isWorkspaceInitializationPending: () => false,
        expectWorkspaceSlotRequest: () => mockEndSlotExpectation,
        workspaceInitQueue: { acquire: (...args: unknown[]) => mockAcquireSlot(...args) },
      },
    },
  } as never);
}

describe('workspaceInitRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInitializeWorkspaceWorktree.mockResolvedValue(undefined);
    mockRetryQueuedDispatchAfterWorkspaceReady.mockResolvedValue(undefined);
    mockGetQueuePosition.mockReturnValue(null);
    mockAcquireSlot.mockResolvedValue({ release: mockReleaseSlot });
  });

  it('returns initialization status with policy fields', async () => {
    mockFindInitStatus.mockResolvedValue({
      id: 'w1',
      status: 'FAILED',
      initErrorMessage: 'boom',
      initOutput: 'out',
      initStartedAt: new Date('2026-01-01T00:00:00.000Z'),
      initCompletedAt: null,
      worktreePath: null,
    });
    mockGetWorkspaceInitPolicy.mockReturnValue({ phase: 'FAILED', banner: 'retry' });

    const caller = createCaller();
    await expect(caller.getInitStatus({ id: 'w1' })).resolves.toEqual({
      retryAvailability: { status: 'AVAILABLE' },
      status: 'FAILED',
      initErrorMessage: 'boom',
      initOutput: 'out',
      initStartedAt: new Date('2026-01-01T00:00:00.000Z'),
      initCompletedAt: null,
      phase: 'FAILED',
      chatBanner: 'retry',
      hasWorktreePath: false,
      initQueuePosition: null,
      initPending: false,
    });
  });

  it('reports how many initializations are ahead of a waiting workspace', async () => {
    mockFindInitStatus.mockResolvedValue({
      id: 'w1',
      status: 'NEW',
      initErrorMessage: null,
      initOutput: null,
      initStartedAt: null,
      initCompletedAt: null,
      worktreePath: null,
    });
    mockGetWorkspaceInitPolicy.mockReturnValue({ phase: 'PROVISIONING', banner: null });
    mockGetQueuePosition.mockImplementation((id: string) => (id === 'w1' ? 1 : null));

    await expect(createCaller().getInitStatus({ id: 'w1' })).resolves.toMatchObject({
      status: 'NEW',
      initQueuePosition: 1,
    });
  });

  it('retries full initialization when worktree is missing', async () => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w1',
      status: 'FAILED',
      worktreePath: null,
      branchName: 'feature/x',
      project: { worktreeBasePath: '/tmp/worktrees' },
    });
    mockResetToNew.mockResolvedValue({ id: 'w1', status: 'NEW' });
    mockGetInitMode.mockResolvedValue(true);
    mockFindById.mockResolvedValue({ id: 'w1', status: 'NEW' });

    const caller = createCaller();
    await expect(caller.retryInit({ id: 'w1' })).resolves.toEqual({ id: 'w1', status: 'NEW' });

    expect(mockResetToNew).toHaveBeenCalledWith('w1', 3);
    expect(mockSetInitMode).toHaveBeenCalledWith('w1', true);

    await Promise.resolve();
    expect(mockInitializeWorkspaceWorktree).toHaveBeenCalledWith('w1', {
      branchName: 'feature/x',
      useExistingBranch: true,
      priority: 'interactive',
    });
  });

  it.each([
    ['with a setup warning', 'setup script failed'],
    ['without a setup warning', null],
  ])('recreates a missing worktree for a READY workspace %s', async (_label, initErrorMessage) => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w1',
      status: 'READY',
      initErrorMessage,
      worktreePath: null,
      branchName: 'feature/x',
      project: { worktreeBasePath: '/tmp/worktrees' },
    });
    mockStartProvisioningFromReady.mockResolvedValue({ id: 'w1', status: 'PROVISIONING' });
    mockGetInitMode.mockResolvedValue(undefined);
    mockFindById.mockResolvedValue({ id: 'w1', status: 'PROVISIONING' });

    await expect(createCaller().retryInit({ id: 'w1' })).resolves.toEqual({
      id: 'w1',
      status: 'PROVISIONING',
    });

    expect(mockResetToNew).not.toHaveBeenCalled();
    expect(mockStartProvisioningFromReady).toHaveBeenCalledWith('w1', 3);
    expect(mockExecuteStartupScriptPipeline).not.toHaveBeenCalled();
    expect(mockInitializeWorkspaceWorktree).toHaveBeenCalledWith('w1', {
      branchName: 'feature/x',
      useExistingBranch: undefined,
      priority: 'interactive',
      provisioningAlreadyStarted: true,
    });
  });

  it.each(['FAILED', 'READY'] as const)(
    'does not restart a %s workspace without a worktree when reading its init mode fails',
    async (status) => {
      mockFindByIdWithProject.mockResolvedValue({
        id: 'w1',
        status,
        initErrorMessage: null,
        worktreePath: null,
        project: { worktreeBasePath: '/tmp/worktrees' },
      });
      mockGetInitMode.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(createCaller().retryInit({ id: 'w1' })).rejects.toThrow('database unavailable');

      expect(mockResetToNew).not.toHaveBeenCalled();
      expect(mockStartProvisioningFromReady).not.toHaveBeenCalled();
      expect(mockInitializeWorkspaceWorktree).not.toHaveBeenCalled();
    }
  );

  it('throws TOO_MANY_REQUESTS when a missing-worktree READY retry exceeds max retries', async () => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w1',
      status: 'READY',
      initErrorMessage: null,
      worktreePath: null,
      project: { worktreeBasePath: '/tmp/worktrees' },
    });
    mockStartProvisioningFromReady.mockResolvedValue(null);

    await expect(createCaller().retryInit({ id: 'w1' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(mockInitializeWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it('retries failed initialization with existing worktree in the background', async () => {
    const deferredInit = createDeferredPromise<void>();
    const workspace = {
      id: 'w2',
      status: 'FAILED',
      worktreePath: '/tmp/w2',
      branchName: 'feature/w2',
      project: { id: 'p1' },
    };
    let initFinished = false;
    mockFindByIdWithProject.mockResolvedValue(workspace);
    mockStartProvisioning.mockResolvedValue({ status: 'PROVISIONING' });
    mockInitializeWorkspaceWorktree.mockImplementation(async () => {
      await deferredInit.promise;
      initFinished = true;
    });
    mockFindById.mockResolvedValue({ id: 'w2', status: 'PROVISIONING' });

    const caller = createCaller();
    await expect(caller.retryInit({ id: 'w2' })).resolves.toEqual({
      id: 'w2',
      status: 'PROVISIONING',
    });

    expect(initFinished).toBe(false);
    expect(mockStartProvisioning).toHaveBeenCalledWith('w2', { maxRetries: 3 });
    expect(mockInitializeWorkspaceWorktree).toHaveBeenCalledWith('w2', {
      branchName: 'feature/w2',
      provisioningAlreadyStarted: true,
      priority: 'interactive',
    });
    deferredInit.resolve();
    await deferredInit.promise;
  });

  it('validates retry preconditions', async () => {
    const caller = createCaller();

    mockFindByIdWithProject.mockResolvedValue(null);
    await expect(caller.retryInit({ id: 'missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    mockFindByIdWithProject.mockResolvedValue({
      id: 'w1',
      status: 'READY',
      project: { worktreeBasePath: '/tmp' },
      worktreePath: '/tmp/w1',
      initErrorMessage: null,
    });
    await expect(caller.retryInit({ id: 'w1' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    mockFindByIdWithProject.mockResolvedValue({
      id: 'w1',
      status: 'FAILED',
      project: { worktreeBasePath: '/tmp' },
      worktreePath: null,
    });
    mockResetToNew.mockResolvedValue(null);
    await expect(caller.retryInit({ id: 'w1' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
  });

  it('rejects retry initialization from untrusted requests', async () => {
    const caller = createCaller({
      remoteAddress: '203.0.113.10',
      origin: 'https://attacker.example',
      isLocal: false,
    });

    await expect(caller.retryInit({ id: 'w1' })).rejects.toThrow(
      'trusted local Factory Factory client'
    );
    expect(mockFindByIdWithProject).not.toHaveBeenCalled();
    expect(mockInitializeWorkspaceWorktree).not.toHaveBeenCalled();
    expect(mockExecuteStartupScriptPipeline).not.toHaveBeenCalled();
  });

  it('throws TOO_MANY_REQUESTS when failed existing-worktree retry exceeds max retries', async () => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w2',
      status: 'FAILED',
      project: { worktreeBasePath: '/tmp' },
      worktreePath: '/tmp/w2',
    });
    mockStartProvisioning.mockResolvedValue(null);

    const caller = createCaller();
    await expect(caller.retryInit({ id: 'w2' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(mockInitializeWorkspaceWorktree).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when getInitStatus workspace is missing', async () => {
    mockFindInitStatus.mockResolvedValue(null);
    const caller = createCaller();
    await expect(caller.getInitStatus({ id: 'missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('acknowledges a READY setup retry while the script is still running', async () => {
    const script = Promise.withResolvers<{ handled: boolean }>();
    const started = Promise.withResolvers<void>();
    const workspace = {
      id: 'w3',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w3',
      project: { id: 'p1' },
    };
    const provisioning = { ...workspace, status: 'PROVISIONING' };
    mockFindByIdWithProject.mockResolvedValue(workspace);
    mockStartProvisioningFromReady.mockResolvedValue(provisioning);
    mockFindById.mockResolvedValue(provisioning);
    mockReadConfig.mockResolvedValue(null);
    mockExecuteStartupScriptPipeline.mockImplementationOnce(() => {
      started.resolve();
      return script.promise;
    });

    let response: unknown;
    const retry = createCaller()
      .retryInit({ id: 'w3' })
      .then((result) => {
        response = result;
      });
    try {
      await started.promise;
      await vi.waitFor(() => expect(response).toMatchObject({ status: 'PROVISIONING' }));
      expect(mockReleaseSlot).not.toHaveBeenCalled();
    } finally {
      script.resolve({ handled: true });
      await retry;
      await vi.waitFor(() => expect(mockRetryQueuedDispatchAfterWorkspaceReady).toHaveBeenCalled());
    }
  });

  it('retries startup script pipeline for READY+warning workspace', async () => {
    const workspace = {
      id: 'w3',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w3',
      project: { id: 'p1' },
    };
    mockFindByIdWithProject.mockResolvedValue(workspace);
    mockStartProvisioningFromReady.mockResolvedValue({ status: 'PROVISIONING' });
    mockReadConfig.mockResolvedValue({ setupCommands: [] });
    mockExecuteStartupScriptPipeline.mockResolvedValue({
      handled: true,
      success: true,
    });
    mockFindById.mockResolvedValue({ id: 'w3', status: 'READY' });

    const caller = createCaller();
    await expect(caller.retryInit({ id: 'w3' })).resolves.toEqual({ id: 'w3', status: 'READY' });

    expect(mockStartProvisioningFromReady).toHaveBeenCalledWith('w3', 3);
    expect(mockReadConfig).toHaveBeenCalledWith('/tmp/w3');
    expect(mockExecuteStartupScriptPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'w3',
        worktreePath: '/tmp/w3',
      })
    );
    await vi.waitFor(() =>
      expect(mockRetryQueuedDispatchAfterWorkspaceReady).toHaveBeenCalledWith('w3', null)
    );
    const pipelineCallOrder = mockExecuteStartupScriptPipeline.mock.invocationCallOrder[0];
    const retryDispatchCallOrder =
      mockRetryQueuedDispatchAfterWorkspaceReady.mock.invocationCallOrder[0];
    if (pipelineCallOrder === undefined || retryDispatchCallOrder === undefined) {
      throw new Error('Expected startup pipeline and queued dispatch to be called');
    }
    expect(pipelineCallOrder).toBeLessThan(retryDispatchCallOrder);
    // The slot covers the scripts only: the dispatch can run a whole agent turn.
    expect(mockAcquireSlot).toHaveBeenCalledWith({ workspaceId: 'w3', priority: 'interactive' });
    const acquireOrder = mockAcquireSlot.mock.invocationCallOrder[0]!;
    const releaseOrder = mockReleaseSlot.mock.invocationCallOrder[0]!;
    expect(acquireOrder).toBeLessThan(mockStartProvisioningFromReady.mock.invocationCallOrder[0]!);
    expect(releaseOrder).toBeGreaterThan(pipelineCallOrder);
    expect(releaseOrder).toBeLessThan(retryDispatchCallOrder);
  });

  it('re-reads the READY+warning workspace after its slot wait and skips a changed one', async () => {
    const requested = {
      id: 'w3',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w3',
      initRetryCount: 0,
      project: { id: 'p1' },
    };
    mockFindByIdWithProject
      .mockResolvedValueOnce(requested)
      .mockResolvedValueOnce(requested)
      // Changed while the retry waited for its slot.
      .mockResolvedValueOnce({ ...requested, initRetryCount: 1 });
    mockFindById.mockResolvedValue({ id: 'w3', status: 'READY' });

    await createCaller().retryInit({ id: 'w3' });

    expect(mockFindByIdWithProject).toHaveBeenCalledTimes(3);
    expect(mockStartProvisioningFromReady).not.toHaveBeenCalled();
    expect(mockExecuteStartupScriptPipeline).not.toHaveBeenCalled();
    expect(mockReleaseSlot).toHaveBeenCalledOnce();
    // It reported a queue position until it asked for the slot.
    expect(mockEndSlotExpectation).toHaveBeenCalled();
    expect(mockEndSlotExpectation.mock.invocationCallOrder[0]!).toBeLessThan(
      mockAcquireSlot.mock.invocationCallOrder[0]!
    );
  });

  it('releases the READY+warning retry slot when the setup scripts fail', async () => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w3',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w3',
      project: { id: 'p1' },
    });
    mockStartProvisioningFromReady.mockResolvedValue({ status: 'PROVISIONING' });
    mockReadConfig.mockResolvedValue(null);
    mockExecuteStartupScriptPipeline.mockRejectedValue(new Error('script crashed'));

    await createCaller().retryInit({ id: 'w3' });

    await vi.waitFor(() => expect(mockReleaseSlot).toHaveBeenCalledOnce());
    expect(mockMarkReadyWithWarning).toHaveBeenCalledWith(
      'w3',
      'Setup retry failed: script crashed'
    );
    expect(mockRetryQueuedDispatchAfterWorkspaceReady).not.toHaveBeenCalled();
  });

  it('restores READY before dispatch when retry has no remaining startup scripts', async () => {
    const workspace = {
      id: 'w3',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w3',
      project: { id: 'p1' },
    };
    mockFindByIdWithProject.mockResolvedValue(workspace);
    mockStartProvisioningFromReady.mockImplementation(() => {
      workspace.status = 'PROVISIONING';
      return Promise.resolve(workspace);
    });
    mockReadConfig.mockResolvedValue({ scripts: {} });
    mockExecuteStartupScriptPipeline.mockResolvedValue({
      handled: false,
      success: true,
    });
    mockMarkReady.mockImplementation(() => {
      workspace.status = 'READY';
      return Promise.resolve();
    });
    mockFindById.mockImplementation(() => Promise.resolve(workspace));
    let statusAtDispatch: string | undefined;
    mockRetryQueuedDispatchAfterWorkspaceReady.mockImplementationOnce(() => {
      statusAtDispatch = workspace.status;
      return Promise.resolve();
    });

    await createCaller().retryInit({ id: 'w3' });

    await vi.waitFor(() => expect(statusAtDispatch).toBe('READY'));
    expect(mockMarkReady).toHaveBeenCalledWith('w3');
  });

  it('throws TOO_MANY_REQUESTS when READY+warning retry exceeds max retries', async () => {
    mockFindByIdWithProject.mockResolvedValue({
      id: 'w4',
      status: 'READY',
      initErrorMessage: 'setup script failed',
      worktreePath: '/tmp/w4',
      project: { id: 'p1' },
    });
    mockStartProvisioningFromReady.mockResolvedValue(null);

    const caller = createCaller();
    await expect(caller.retryInit({ id: 'w4' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
  });
});

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
