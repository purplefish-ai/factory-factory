import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import type { DeliverWorkspaceNotificationInput } from '@/backend/orchestration/workspace-lifecycle/workspace-notification-delivery.orchestrator';

const mockArchiveWorkspace = vi.hoisted(() => vi.fn());
const mockCreateChildWorkspace = vi.hoisted(() => vi.fn());
const mockDeliverWorkspaceNotification = vi.hoisted(() =>
  vi.fn<(input: DeliverWorkspaceNotificationInput) => Promise<{ delivered: boolean }>>()
);
const mockFindByIdWithProject = vi.hoisted(() => vi.fn());
const mockFindChildrenWithStatus = vi.hoisted(() => vi.fn());
const mockFindParentWorkspace = vi.hoisted(() => vi.fn());
const mockCountPending = vi.hoisted(() => vi.fn());
const mockGetAllPendingRequests = vi.hoisted(() => vi.fn());
const mockGetRuntimeSnapshot = vi.hoisted(() => vi.fn());
const mockUnreadMailCounts = vi.hoisted(() => vi.fn());
const mockListMail = vi.hoisted(() => vi.fn());
const mockReadMail = vi.hoisted(() => vi.fn());
const mockAckMail = vi.hoisted(() => vi.fn());
const mockRecoverWorkspaceMail = vi.hoisted(() => vi.fn());
const mockRetryWake = vi.hoisted(() => vi.fn());
const mockWakeChildWorkspaceMail = vi.hoisted(() => vi.fn());
const mockGetQueuePosition = vi.hoisted(() => vi.fn());
const mockGetSnapshotEntry = vi.hoisted(() => vi.fn());

import { workspaceChildrenRouter } from './children.trpc';

function createCaller(requestTrust?: {
  remoteAddress?: string;
  origin?: string;
  isLocal: boolean;
}) {
  const services = {
    childReviews: { queueState: () => new Map(), recentReview: () => null },
    archiveWorkspace: (...args: unknown[]) => mockArchiveWorkspace(...args),
    configService: {
      getCorsConfig: () => ({
        allowedOrigins: ['http://localhost:3000'],
        trustedLocalCidrs: [],
      }),
    },
    createChildWorkspace: (...args: unknown[]) => mockCreateChildWorkspace(...args),
    getWorkspaceInitQueuePosition: (id: string) => mockGetQueuePosition(id),
    deliverWorkspaceNotification: (input: DeliverWorkspaceNotificationInput) =>
      mockDeliverWorkspaceNotification(input),
    workspaceDataService: {
      findByIdWithProject: (...args: unknown[]) => mockFindByIdWithProject(...args),
    },
    workspaceRelationshipsService: {
      findChildrenWithStatus: (...args: unknown[]) => mockFindChildrenWithStatus(...args),
      findParent: (...args: unknown[]) => mockFindParentWorkspace(...args),
    },
    recoverWorkspaceMail: (...args: unknown[]) => mockRecoverWorkspaceMail(...args),
    wakeChildWorkspaceMail: (...args: unknown[]) => mockWakeChildWorkspaceMail(...args),
    workspaceNotificationService: {
      unreadCountsForProject: (...args: unknown[]) => mockUnreadMailCounts(...args),
      listMail: (...args: unknown[]) => mockListMail(...args),
      readMail: (...args: unknown[]) => mockReadMail(...args),
      ackMail: (...args: unknown[]) => mockAckMail(...args),
      retryWake: (...args: unknown[]) => mockRetryWake(...args),
      countPending: (...args: unknown[]) => mockCountPending(...args),
    },
    sessionDomainService: {
      getAllPendingRequests: () => mockGetAllPendingRequests(),
    },
    sessionLifecycleService: {
      getRuntimeSnapshot: (...args: unknown[]) => mockGetRuntimeSnapshot(...args),
    },
    workspaceSnapshotStore: {
      getByWorkspaceId: (...args: unknown[]) => mockGetSnapshotEntry(...args),
    },
  };
  return {
    caller: workspaceChildrenRouter.createCaller({
      requestTrust,
      appContext: { services },
    } as never),
    services,
  };
}

const child = {
  id: 'child-1',
  name: 'Child WS',
  parentWorkspaceId: 'parent-1',
  projectId: 'child-project-1',
  project: { name: 'Child Project' },
  prs: [] as unknown[],
};

const parent = {
  id: 'parent-1',
  name: 'Parent WS',
  parentWorkspaceId: null,
  projectId: 'parent-project-1',
  project: { name: 'Parent Project' },
};

describe('workspaceChildrenRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeliverWorkspaceNotification.mockResolvedValue({ delivered: true });
    mockGetAllPendingRequests.mockReturnValue(new Map());
    mockGetQueuePosition.mockReturnValue(null);
    mockGetSnapshotEntry.mockReturnValue(undefined);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
  });

  it('reports the queue position of a child that has to wait to set up', async () => {
    mockCreateChildWorkspace.mockResolvedValue('child-queued');
    mockGetQueuePosition.mockImplementation((id: string) => (id === 'child-queued' ? 2 : null));
    const { caller } = createCaller();

    await expect(
      caller.createChild({ parentWorkspaceId: 'parent-1', projectId: 'project-1', name: 'Queued' })
    ).resolves.toEqual({ workspaceId: 'child-queued', initQueuePosition: 2 });
  });

  it('creates child workspaces through the child orchestration use case', async () => {
    mockCreateChildWorkspace.mockResolvedValue('child-created');
    const { caller } = createCaller();

    await expect(
      caller.createChild({
        parentWorkspaceId: 'parent-1',
        projectId: 'project-1',
        name: 'New Child',
        description: 'description',
        initialPrompt: 'start here',
        reportBackOn: 'PR ready',
      })
    ).resolves.toEqual({ workspaceId: 'child-created', initQueuePosition: null });

    expect(mockCreateChildWorkspace).toHaveBeenCalledWith({
      parentWorkspaceId: 'parent-1',
      projectId: 'project-1',
      name: 'New Child',
      description: 'description',
      initialPrompt: 'start here',
      reportBackOn: 'PR ready',
    });
  });

  it('rejects child creation from an untrusted request', async () => {
    const { caller } = createCaller({
      remoteAddress: '203.0.113.10',
      origin: 'https://attacker.example',
      isLocal: false,
    });

    await expect(
      caller.createChild({
        parentWorkspaceId: 'parent-1',
        projectId: 'project-1',
        name: 'New Child',
      })
    ).rejects.toThrow('trusted local Factory Factory client');
    expect(mockCreateChildWorkspace).not.toHaveBeenCalled();
  });

  it('lists child summaries and resolves the parent summary', async () => {
    const createdAt = new Date('2026-07-17T12:00:00.000Z');
    mockFindChildrenWithStatus.mockResolvedValue([
      {
        ...child,
        description: 'Child description',
        status: 'READY',
        prState: 'NONE',
        prUrl: null,
        project: { name: 'Child Project', slug: 'child-project' },
        agentSessions: [],
        createdAt,
      },
    ]);
    mockFindParentWorkspace.mockResolvedValue({
      ...parent,
      project: { name: 'Parent Project', slug: 'parent-project' },
    });
    const { caller } = createCaller();

    await expect(caller.listChildren({ parentWorkspaceId: 'parent-1' })).resolves.toEqual([
      {
        id: 'child-1',
        name: 'Child WS',
        description: 'Child description',
        status: 'READY',
        prState: 'NONE',
        prUrl: null,
        projectId: 'child-project-1',
        projectName: 'Child Project',
        projectSlug: 'child-project',
        kanbanColumn: 'DONE',
        prs: [],
        agentStatus: { label: 'Idle', isWorking: false, needsUser: false },
        reviews: {},
        createdAt,
      },
    ]);
    // A child that finished with edits and no PR still needs its parent's attention.
    mockGetSnapshotEntry.mockReturnValue({
      gitStats: { total: 2, additions: 5, deletions: 1, hasUncommitted: false },
    });
    await expect(caller.listChildren({ parentWorkspaceId: 'parent-1' })).resolves.toEqual([
      expect.objectContaining({ id: 'child-1', kanbanColumn: 'WAITING' }),
    ]);
    expect(mockGetSnapshotEntry).toHaveBeenLastCalledWith('child-1');
    await expect(caller.getParent({ childWorkspaceId: 'child-1' })).resolves.toEqual({
      id: 'parent-1',
      name: 'Parent WS',
      projectId: 'parent-project-1',
      projectName: 'Parent Project',
      projectSlug: 'parent-project',
    });
  });

  it('reports review status per PR and keeps review sessions out of the agent status', async () => {
    mockFindChildrenWithStatus.mockResolvedValue([
      {
        ...child,
        description: null,
        status: 'READY',
        prState: 'OPEN',
        prUrl: null,
        project: { name: 'Child Project', slug: 'child-project' },
        prs: [
          { id: 'pr-running', number: 1, url: 'u1', state: 'OPEN' },
          { id: 'pr-queued', number: 2, url: 'u2', state: 'OPEN' },
        ],
        agentSessions: [
          {
            id: 'review-1',
            name: null,
            workflow: 'adversarial_review',
            model: null,
            status: 'RUNNING',
            workspacePrId: 'pr-running',
          },
        ],
        createdAt: new Date('2026-07-17T12:00:00.000Z'),
      },
    ]);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-07-17T12:00:00.000Z',
    });
    const { caller, services } = createCaller();
    services.childReviews.queueState = () =>
      new Map([['child-1:pr-queued', { state: 'queued' as const, position: 2 }]]);

    const [result] = await caller.listChildren({ parentWorkspaceId: 'parent-1' });

    expect(result?.reviews).toEqual({
      'pr-running': { state: 'running' },
      'pr-queued': { state: 'queued', position: 2 },
    });
    // The board still counts the running review; the agent status does not.
    expect(result?.kanbanColumn).toBe('WORKING');
    expect(result?.agentStatus).toEqual({ label: 'Idle', isWorking: false, needsUser: false });
  });

  it('derives a child column from live session state, not a snapshot entry', async () => {
    // The child panel used to read a persisted column. Deriving on read means a
    // child with a live session shows WORKING even when nothing has populated
    // the snapshot store yet, and uses the same predicate as the board.
    mockFindChildrenWithStatus.mockResolvedValue([
      {
        ...child,
        description: null,
        status: 'READY',
        prState: 'NONE',
        prUrl: null,
        project: { name: 'Child Project', slug: 'child-project' },
        agentSessions: [
          { id: 'sess-1', name: null, workflow: null, model: null, status: 'ACTIVE' },
        ],
        createdAt: new Date('2026-07-17T12:00:00.000Z'),
      },
    ]);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'running',
      processState: 'alive',
      activity: 'WORKING',
      updatedAt: '2026-07-17T12:00:00.000Z',
    });
    const { caller } = createCaller();

    const children = await caller.listChildren({ parentWorkspaceId: 'parent-1' });

    expect(children[0]?.kanbanColumn).toBe('WORKING');
    expect(children[0]?.agentStatus).toEqual({
      label: 'Working',
      isWorking: true,
      needsUser: false,
    });
  });

  it('reports a child agent waiting on a request as needing the user', async () => {
    mockFindChildrenWithStatus.mockResolvedValue([
      {
        ...child,
        description: null,
        status: 'READY',
        prState: 'NONE',
        prUrl: null,
        project: { name: 'Child Project', slug: 'child-project' },
        agentSessions: [
          { id: 'sess-1', name: null, workflow: 'followup', model: null, status: 'RUNNING' },
        ],
        createdAt: new Date('2026-07-17T12:00:00.000Z'),
      },
    ]);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: '2026-07-17T12:00:00.000Z',
    });
    mockGetAllPendingRequests.mockReturnValue(new Map([['sess-1', { toolName: 'Bash' }]]));
    const { caller } = createCaller();

    const [result] = await caller.listChildren({ parentWorkspaceId: 'parent-1' });

    expect(result?.agentStatus).toEqual({
      label: 'Waiting for you',
      isWorking: false,
      needsUser: true,
    });
  });

  it.each([
    {
      name: 'an idle legacy loop session',
      fields: { mode: 'AUTO_ITERATION', autoIterationStatus: 'RUNNING' },
      runtime: {},
      pending: false,
      column: 'DONE',
    },
    {
      name: 'permission blocking an active loop',
      fields: { mode: 'AUTO_ITERATION', autoIterationStatus: 'RUNNING' },
      runtime: {},
      pending: true,
      column: 'WAITING',
    },
    {
      name: 'a runtime error blocking an active loop',
      fields: { mode: 'AUTO_ITERATION', autoIterationStatus: 'RUNNING' },
      runtime: { phase: 'error', errorMessage: 'crashed' },
      pending: false,
      column: 'WAITING',
    },
    {
      name: 'an archiving child with a starting session',
      fields: { status: 'ARCHIVING' },
      runtime: { phase: 'starting' },
      pending: false,
      column: null,
    },
    {
      name: 'a merge conflict while CI is pending',
      fields: { prState: 'OPEN', prCiStatus: 'PENDING', prHasMergeConflict: true },
      runtime: {},
      pending: false,
      column: 'WAITING',
    },
    {
      name: 'paused monitoring while CI is pending',
      fields: {
        prState: 'OPEN',
        prCiStatus: 'PENDING',
        ratchetEnabled: true,
        prMonitoring: {
          enabled: true,
          deliveryMode: 'MAIN',
          recipientSessionId: 'sess-1',
          bindingRevision: 1,
          pauseReason: 'DELIVERY_FAILED',
          pendingEventCount: 1,
        },
      },
      runtime: {},
      pending: false,
      column: 'WAITING',
    },
  ])('preserves the child result for $name', async ({ fields, runtime, pending, column }) => {
    const createdAt = new Date('2026-07-17T12:00:00.000Z');
    const row = {
      ...child,
      description: null,
      status: 'READY',
      prs: [],
      prState: 'NONE',
      prUrl: 'https://github.com/org/repo/pull/1',
      prCiStatus: 'UNKNOWN',
      prUpdatedAt: createdAt,
      prHasMergeConflict: false,
      ratchetEnabled: false,
      ratchetState: 'IDLE',
      hasHadSessions: true,
      project: { name: 'Child Project', slug: 'child-project' },
      agentSessions: [{ id: 'sess-1', name: null, workflow: null, model: null, status: 'RUNNING' }],
      createdAt,
      ...fields,
    };
    mockFindChildrenWithStatus.mockResolvedValue([row]);
    mockGetRuntimeSnapshot.mockReturnValue({
      phase: 'idle',
      processState: 'alive',
      activity: 'IDLE',
      updatedAt: createdAt.toISOString(),
      ...runtime,
    });
    mockGetAllPendingRequests.mockReturnValue(
      pending ? new Map([['sess-1', { toolName: 'Bash' }]]) : new Map()
    );
    const { caller } = createCaller();

    expect(await caller.listChildren({ parentWorkspaceId: 'parent-1' })).toEqual([
      {
        id: 'child-1',
        name: 'Child WS',
        description: null,
        status: row.status,
        prs: [],
        prState: row.prState,
        prUrl: 'https://github.com/org/repo/pull/1',
        kanbanColumn: column,
        agentStatus: {
          label: expect.any(String),
          isWorking: expect.any(Boolean),
          needsUser: expect.any(Boolean),
        },
        reviews: {},
        projectId: 'child-project-1',
        projectName: 'Child Project',
        projectSlug: 'child-project',
        createdAt,
      },
    ]);
  });

  it('returns null when a child has no parent summary', async () => {
    mockFindParentWorkspace.mockResolvedValue(null);
    const { caller } = createCaller();

    await expect(caller.getParent({ childWorkspaceId: 'child-1' })).resolves.toBeNull();
  });

  it('delegates child-to-parent delivery with child metadata and UI construction', async () => {
    mockFindByIdWithProject.mockResolvedValue(child);
    const { caller } = createCaller();

    await expect(
      caller.sendMessageToParent({ childWorkspaceId: 'child-1', message: 'hello parent' })
    ).resolves.toEqual({ delivered: true });

    expect(mockDeliverWorkspaceNotification).toHaveBeenCalledWith({
      direction: 'CHILD_TO_PARENT',
      targetWorkspaceId: 'parent-1',
      sourceWorkspace: {
        id: 'child-1',
        name: 'Child WS',
        projectName: 'Child Project',
      },
      message: 'hello parent',
      buildUiEvent: expect.any(Function),
    });
    const deliveryInput = mockDeliverWorkspaceNotification.mock.calls[0]?.[0];
    if (!deliveryInput) {
      throw new Error('Expected child-to-parent delivery input');
    }
    expect(
      deliveryInput.buildUiEvent({
        sourceWorkspace: deliveryInput.sourceWorkspace,
        message: deliveryInput.message,
        timestamp: '2026-07-17T12:00:00.000Z',
      })
    ).toEqual({
      type: 'child_workspace_update',
      childWorkspaceId: 'child-1',
      childWorkspaceName: 'Child WS',
      childProjectName: 'Child Project',
      text: 'hello parent',
      timestamp: '2026-07-17T12:00:00.000Z',
    });
  });

  it.each([
    {
      workspace: null,
      expectedCode: 'NOT_FOUND',
      expectedMessage: 'Workspace not found: child-1',
    },
    {
      workspace: { ...child, parentWorkspaceId: null },
      expectedCode: 'BAD_REQUEST',
      expectedMessage: 'This workspace has no parent',
    },
  ])('rejects invalid child-to-parent relationship: $expectedCode', async (testCase) => {
    mockFindByIdWithProject.mockResolvedValue(testCase.workspace);
    const { caller } = createCaller();

    await expect(
      caller.sendMessageToParent({ childWorkspaceId: 'child-1', message: 'hello' })
    ).rejects.toMatchObject({ code: testCase.expectedCode, message: testCase.expectedMessage });
    expect(mockDeliverWorkspaceNotification).not.toHaveBeenCalled();
  });

  it('delegates parent-to-child delivery with parent metadata and UI construction', async () => {
    mockFindByIdWithProject.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'child-1' ? child : parent
    );
    const { caller } = createCaller();

    await expect(
      caller.sendMessageToChild({
        parentWorkspaceId: 'parent-1',
        childWorkspaceId: 'child-1',
        message: 'hello child',
      })
    ).resolves.toEqual({ delivered: true });

    expect(mockDeliverWorkspaceNotification).toHaveBeenCalledWith({
      direction: 'PARENT_TO_CHILD',
      targetWorkspaceId: 'child-1',
      sourceWorkspace: {
        id: 'parent-1',
        name: 'Parent WS',
        projectName: 'Parent Project',
      },
      message: 'hello child',
      buildUiEvent: expect.any(Function),
    });
    const deliveryInput = mockDeliverWorkspaceNotification.mock.calls[0]?.[0];
    if (!deliveryInput) {
      throw new Error('Expected parent-to-child delivery input');
    }
    expect(
      deliveryInput.buildUiEvent({
        sourceWorkspace: deliveryInput.sourceWorkspace,
        message: deliveryInput.message,
        timestamp: '2026-07-17T12:00:01.000Z',
      })
    ).toEqual({
      type: 'parent_workspace_update',
      parentWorkspaceId: 'parent-1',
      parentWorkspaceName: 'Parent WS',
      parentProjectName: 'Parent Project',
      text: 'hello child',
      timestamp: '2026-07-17T12:00:01.000Z',
    });
  });

  it('rejects a parent-to-child message for a mismatched relationship', async () => {
    mockFindByIdWithProject.mockResolvedValue({ ...child, parentWorkspaceId: 'other-parent' });
    const { caller } = createCaller();

    await expect(
      caller.sendMessageToChild({
        parentWorkspaceId: 'parent-1',
        childWorkspaceId: 'child-1',
        message: 'hello child',
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'The specified child workspace does not belong to this parent',
    });
    expect(mockDeliverWorkspaceNotification).not.toHaveBeenCalled();
  });

  it('returns pending when parent metadata disappears before delivery', async () => {
    mockFindByIdWithProject.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'child-1' ? child : null
    );
    const { caller } = createCaller();

    await expect(
      caller.sendMessageToChild({
        parentWorkspaceId: 'parent-1',
        childWorkspaceId: 'child-1',
        message: 'hello child',
      })
    ).resolves.toEqual({ delivered: false });
    expect(mockDeliverWorkspaceNotification).not.toHaveBeenCalled();
  });

  it('archives a validated child and counts pending notifications', async () => {
    mockFindByIdWithProject.mockResolvedValue(child);
    mockArchiveWorkspace.mockResolvedValue({
      archived: true,
      archiveAttemptId: 'internal-attempt',
    });
    mockCountPending.mockResolvedValue(3);
    const { caller, services } = createCaller();

    await expect(
      caller.archiveChild({ parentWorkspaceId: 'parent-1', childWorkspaceId: 'child-1' })
    ).resolves.toEqual({ archived: true });
    expect(mockArchiveWorkspace).toHaveBeenCalledWith(child, {}, services);
    await expect(
      caller.archiveChild({
        parentWorkspaceId: 'parent-1',
        childWorkspaceId: 'child-1',
        removeGitIndexLock: true,
      })
    ).resolves.toEqual({ archived: true });
    expect(mockArchiveWorkspace).toHaveBeenLastCalledWith(
      child,
      { removeGitIndexLock: true },
      services
    );
    await expect(caller.getPendingNotificationCount({ workspaceId: 'parent-1' })).resolves.toBe(3);
  });
});

describe('wakeChildren', () => {
  it('wakes the children of an existing parent and returns the per-child report', async () => {
    mockFindByIdWithProject.mockResolvedValue({ id: 'parent-1' });
    const report = [{ childWorkspaceId: 'child-1', name: 'Child', outcome: 'woken' }];
    mockWakeChildWorkspaceMail.mockResolvedValue(report);
    const { caller } = createCaller();

    await expect(caller.wakeChildren({ parentWorkspaceId: 'parent-1' })).resolves.toEqual(report);
    expect(mockWakeChildWorkspaceMail).toHaveBeenLastCalledWith({ parentWorkspaceId: 'parent-1' });
    await caller.wakeChildren({ parentWorkspaceId: 'parent-1', childWorkspaceIds: ['child-1'] });
    expect(mockWakeChildWorkspaceMail).toHaveBeenLastCalledWith({
      parentWorkspaceId: 'parent-1',
      childWorkspaceIds: ['child-1'],
    });
  });

  it('refuses a remote caller because it starts agents', async () => {
    mockWakeChildWorkspaceMail.mockClear();
    const { caller } = createCaller({ remoteAddress: '203.0.113.9', isLocal: false });
    await expect(caller.wakeChildren({ parentWorkspaceId: 'parent-1' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mockWakeChildWorkspaceMail).not.toHaveBeenCalled();
  });

  it('rejects an unknown parent and an empty id list without waking anything', async () => {
    mockWakeChildWorkspaceMail.mockClear();
    mockFindByIdWithProject.mockResolvedValue(null);
    const { caller } = createCaller();

    await expect(caller.wakeChildren({ parentWorkspaceId: 'gone' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      caller.wakeChildren({ parentWorkspaceId: 'parent-1', childWorkspaceIds: [] })
    ).rejects.toThrow();
    expect(mockWakeChildWorkspaceMail).not.toHaveBeenCalled();
  });
});

describe('workspace inbox routes', () => {
  it.each(['sendMessageToParent', 'sendMessageToChild'] as const)(
    'validates Prisma task revision bounds before %s delivery',
    async (method) => {
      mockFindByIdWithProject.mockImplementation(async (id: string) =>
        id === 'child-1' ? child : parent
      );
      mockDeliverWorkspaceNotification.mockResolvedValue({ delivered: false });
      const { caller } = createCaller();
      const input = {
        parentWorkspaceId: 'parent-1',
        childWorkspaceId: 'child-1',
        message: 'Report',
      };
      await expect(caller[method]({ ...input, taskRevision: 2_147_483_648 })).rejects.toMatchObject(
        {
          code: 'BAD_REQUEST',
        }
      );
      expect(mockFindByIdWithProject).not.toHaveBeenCalled();
      expect(mockDeliverWorkspaceNotification).not.toHaveBeenCalled();
      await caller[method]({ ...input, taskRevision: 2_147_483_647 });
      expect(mockDeliverWorkspaceNotification).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ taskRevision: 2_147_483_647 })
      );
    }
  );
  it('returns project counts only through the trusted-local boundary with validated output', async () => {
    mockUnreadMailCounts.mockResolvedValue({ recipient: 3 });
    const trusted = createCaller({
      remoteAddress: '127.0.0.1',
      origin: 'http://localhost:3000',
      isLocal: true,
    }).caller;
    await expect(trusted.unreadMailCounts({ projectId: 'project' })).resolves.toEqual({
      recipient: 3,
    });
    expect(mockUnreadMailCounts).toHaveBeenCalledExactlyOnceWith({ projectId: 'project' });
    const untrusted = createCaller({
      remoteAddress: '203.0.113.10',
      origin: 'https://attacker.example',
      isLocal: false,
    }).caller;
    await expect(untrusted.unreadMailCounts({ projectId: 'project' })).rejects.toThrow(
      'trusted local Factory Factory client'
    );
    expect(mockUnreadMailCounts).toHaveBeenCalledTimes(1);
    await expect(trusted.unreadMailCounts({ projectId: '' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    mockUnreadMailCounts.mockResolvedValue({ recipient: -1 });
    await expect(trusted.unreadMailCounts({ projectId: 'project' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
  });

  it('rejects inbox previews and bodies from an untrusted client', async () => {
    mockListMail.mockClear();
    mockReadMail.mockClear();
    const { caller } = createCaller({
      remoteAddress: '203.0.113.10',
      origin: 'https://attacker.example',
      isLocal: false,
    });
    await expect(caller.listMail({ workspaceId: 'recipient' })).rejects.toThrow(
      'trusted local Factory Factory client'
    );
    await expect(caller.readMail({ workspaceId: 'recipient', ids: ['mail'] })).rejects.toThrow(
      'trusted local Factory Factory client'
    );
    expect(mockListMail).not.toHaveBeenCalled();
    expect(mockReadMail).not.toHaveBeenCalled();
  });

  it('allows inbox reads from a trusted local browser', async () => {
    const listed = { items: [], nextCursor: null, revision: 0 };
    const read = { items: [], revision: 0 };
    mockListMail.mockResolvedValue(listed);
    mockReadMail.mockResolvedValue(read);
    const { caller } = createCaller({
      remoteAddress: '127.0.0.1',
      origin: 'http://localhost:3000',
      isLocal: true,
    });
    await expect(caller.listMail({ workspaceId: 'recipient' })).resolves.toEqual(listed);
    await expect(caller.readMail({ workspaceId: 'recipient', ids: ['mail'] })).resolves.toEqual(
      read
    );
  });
  it('lists summaries with validated bounded inputs', async () => {
    mockListMail.mockResolvedValue({ items: [], nextCursor: null, revision: 4 });
    const { caller } = createCaller();
    await expect(
      caller.listMail({ workspaceId: 'recipient', cursor: 3, limit: 2, kinds: ['BLOCKER'] })
    ).resolves.toEqual({ items: [], nextCursor: null, revision: 4 });
    expect(mockListMail).toHaveBeenCalledWith({
      workspaceId: 'recipient',
      cursor: 3,
      limit: 2,
      kinds: ['BLOCKER'],
      includeSuperseded: false,
    });
    await expect(caller.listMail({ workspaceId: 'recipient', limit: 51 })).rejects.toThrow();
  });
  it('maps an insufficient Unicode read budget to a client input error', async () => {
    mockReadMail.mockRejectedValueOnce(new ApplicationError('INVALID_INPUT', 'Increase maxChars'));
    const { caller } = createCaller();
    await expect(
      caller.readMail({ workspaceId: 'recipient', ids: ['mail'], maxChars: 1 })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('reads only selected recipient IDs within a bounded budget', async () => {
    mockReadMail.mockResolvedValue({ items: [], revision: 5 });
    const { caller } = createCaller();
    await caller.readMail({ workspaceId: 'recipient', ids: ['mail'], maxChars: 256, offset: 8 });
    expect(mockReadMail).toHaveBeenCalledWith({
      workspaceId: 'recipient',
      ids: ['mail'],
      maxChars: 256,
      offset: 8,
    });
    await expect(
      caller.readMail({ workspaceId: 'recipient', ids: ['mail'], maxChars: 16_385 })
    ).rejects.toThrow();
  });
  it('acknowledges selected IDs and requests recovery for arrivals after the observed revision', async () => {
    mockAckMail.mockResolvedValue({ acknowledged: 1, revision: 8 });
    mockRecoverWorkspaceMail.mockResolvedValue(undefined);
    const { caller } = createCaller();
    await expect(
      caller.ackMail({ workspaceId: 'recipient', ids: ['mail'], throughRevision: 7 })
    ).resolves.toEqual({ acknowledged: 1, revision: 8 });
    expect(mockAckMail).toHaveBeenCalledWith({
      workspaceId: 'recipient',
      ids: ['mail'],
      throughRevision: 7,
    });
    expect(mockRecoverWorkspaceMail).toHaveBeenCalledWith('recipient');
  });
  it('rejects acknowledgement-triggered wake execution from an untrusted client', async () => {
    mockAckMail.mockClear();
    mockRecoverWorkspaceMail.mockClear();
    const { caller } = createCaller({
      remoteAddress: '203.0.113.10',
      origin: 'https://attacker.example',
      isLocal: false,
    });
    await expect(
      caller.ackMail({ workspaceId: 'recipient', ids: ['mail'], throughRevision: 7 })
    ).rejects.toThrow('trusted local Factory Factory client');
    expect(mockAckMail).not.toHaveBeenCalled();
    expect(mockRecoverWorkspaceMail).not.toHaveBeenCalled();
  });
  it('forwards typed mail metadata on existing parent/child send operations', async () => {
    mockFindByIdWithProject.mockResolvedValueOnce(child).mockResolvedValueOnce(parent);
    mockDeliverWorkspaceNotification.mockResolvedValue({ delivered: false });
    const { caller } = createCaller();
    await caller.sendMessageToChild({
      parentWorkspaceId: 'parent-1',
      childWorkspaceId: 'child-1',
      message: 'Report',
      subject: 'Ready',
      kind: 'COMPLETION',
      taskKey: 'audit',
      taskRevision: 3,
    });
    expect(mockDeliverWorkspaceNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Report',
        subject: 'Ready',
        kind: 'COMPLETION',
        taskKey: 'audit',
        taskRevision: 3,
      })
    );
  });
});

it('requires explicit trusted retry before recovering an ambiguous mail wake', async () => {
  mockRetryWake.mockResolvedValue(true);
  mockRecoverWorkspaceMail.mockResolvedValue({ queued: true });
  const { caller } = createCaller();
  await expect(caller.retryMailWake({ workspaceId: 'recipient' })).resolves.toEqual({
    retried: true,
  });
  expect(mockRetryWake).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'recipient' });
  expect(mockRecoverWorkspaceMail).toHaveBeenCalledExactlyOnceWith('recipient');
  mockRetryWake.mockClear();
  mockRecoverWorkspaceMail.mockClear();
  const untrusted = createCaller({
    remoteAddress: '203.0.113.10',
    origin: 'https://attacker.example',
    isLocal: false,
  }).caller;
  await expect(untrusted.retryMailWake({ workspaceId: 'recipient' })).rejects.toThrow(
    'trusted local Factory Factory client'
  );
  expect(mockRetryWake).not.toHaveBeenCalled();
  expect(mockRecoverWorkspaceMail).not.toHaveBeenCalled();
});

it('does not notify again when there is no ambiguous mail wake to retry', async () => {
  mockRetryWake.mockResolvedValue(false);
  mockRecoverWorkspaceMail.mockClear();
  const { caller } = createCaller();
  await expect(caller.retryMailWake({ workspaceId: 'recipient' })).resolves.toEqual({
    retried: false,
  });
  expect(mockRecoverWorkspaceMail).not.toHaveBeenCalled();
});
