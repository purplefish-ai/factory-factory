import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatImageStore } from '@/backend/lib/chat-image-store';
import type { CLIHealthStatus } from '@/backend/orchestration/cli-health.service';
import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import type {
  AcpRuntimeManager,
  GetOrCreateSessionClientOptions,
} from '@/backend/services/session';
import { SessionStatus } from '@/shared/core';
import { deferred } from '@/test-utils/deferred';
import { noisePng } from '@/test-utils/image-fixtures';
import { SessionProvider } from '@prisma-gen/client';
import type { RequestTrustInfo } from './trpc';

const mockSessionDataService = vi.hoisted(() => ({
  dismissInferredAction: vi.fn(),
  listProviderHistory: vi.fn(),
  readProviderHistoryPreview: vi.fn(),
  acquireProviderHistorySession: vi.fn(),
  completeProviderHistorySession: vi.fn(),
  rollbackProviderHistorySession: vi.fn(),
  findAgentSessionsByWorkspaceId: vi.fn(),
  findAgentSessionById: vi.fn(),
  createAgentSession: vi.fn(),
  createAgentSessionWithinWorkspaceLimit: vi.fn(),
  updateAgentSession: vi.fn(),
  deleteAgentSession: vi.fn(),
  findTerminalSessionsByWorkspaceId: vi.fn(),
  findTerminalSessionById: vi.fn(),
  createTerminalSession: vi.fn(),
  updateTerminalSession: vi.fn(),
  deleteTerminalSession: vi.fn(),
}));

const mockSessionProviderResolverService = vi.hoisted(() => ({
  resolveSessionProvider: vi.fn(),
}));

const mockListQuickActions = vi.hoisted(() => vi.fn());
const mockGetQuickAction = vi.hoisted(() => vi.fn());

import { sessionRouter } from './session.trpc';

type SubagentRuntimeManager = Pick<
  AcpRuntimeManager,
  'isSessionWorking' | 'getSubagentBrowseCapability' | 'listSubagents' | 'readSubagentTranscript'
>;

function createCaller(options?: {
  acpRuntimeManager?: SubagentRuntimeManager;
  transcriptPage?: unknown;
  requestTrust?: RequestTrustInfo;
}) {
  const acpRuntimeManager = {
    isSessionWorking: vi.fn((id: string) => id === 's-working'),
    getSubagentBrowseCapability: vi.fn(),
    listSubagents: vi.fn(),
    readSubagentTranscript: vi.fn(),
  };
  const workspaceDataService = {
    findById: vi.fn(async () => ({ status: 'READY', worktreePath: '/work/example' })),
  };
  const sessionLifecycleService = {
    startSession: vi.fn(async () => undefined),
    getOrCreateSessionClient: vi.fn(
      async (_id: string, options?: GetOrCreateSessionClientOptions) => {
        await options?.attachProviderHistory?.(() => undefined);
      }
    ),
    stopSession: vi.fn(async () => undefined),
    persistClosedSession: vi.fn(async () => undefined),
    ensureSubagentBrowseSession: vi.fn(async () => false),
    synchronizeTitle: vi.fn(),
  };
  const sessionDomainService = {
    clearSession: vi.fn(),
  };
  const chatImageStore = new ChatImageStore();
  const sessionLoadService = {
    readTranscriptPage: vi.fn(async () => options?.transcriptPage),
  };
  const cliHealthService = {
    checkHealth: vi.fn(async (): Promise<CLIHealthStatus> => ({
      claude: { isInstalled: true },
      codex: { isInstalled: true, isAuthenticated: true },
      github: { isInstalled: true, isAuthenticated: true },
      allHealthy: true,
    })),
  };

  return {
    caller: sessionRouter.createCaller({
      requestTrust: options?.requestTrust,
      appContext: {
        services: {
          applicationUpdateAdmission,
          configService: {
            getMaxSessionsPerWorkspace: () => 2,
            getCorsConfig: () => ({
              allowedOrigins: ['http://localhost:3000'],
              trustedLocalCidrs: [],
            }),
            getBackendHost: () => '0.0.0.0',
          },
          acpRuntimeManager: options?.acpRuntimeManager ?? acpRuntimeManager,
          chatImageStore,
          sessionLoadService,
          sessionLifecycleService,
          sessionDomainService,
          sessionDataService: mockSessionDataService,
          workspaceDataService,
          terminalSessionService: {
            findWorkspaceSessions: mockSessionDataService.findTerminalSessionsByWorkspaceId,
            findSession: mockSessionDataService.findTerminalSessionById,
            registerSession: mockSessionDataService.createTerminalSession,
            renameSession: mockSessionDataService.updateTerminalSession,
            removeSession: mockSessionDataService.deleteTerminalSession,
          },
          sessionProviderResolverService: mockSessionProviderResolverService,
          cliHealthService,
          listQuickActions: () => mockListQuickActions(),
          getQuickAction: (id: string) => mockGetQuickAction(id),
        },
      },
    } as never),
    acpRuntimeManager,
    chatImageStore,
    sessionLifecycleService,
    sessionDomainService,
    cliHealthService,
    workspaceDataService,
  };
}

type SubagentBrowseErrorCode = 'INVALID_INPUT' | 'NOT_FOUND' | 'PRECONDITION_FAILED';

function createSubagentRuntimeManager(
  code: SubagentBrowseErrorCode,
  message: string
): SubagentRuntimeManager {
  const error = Object.assign(new Error(message), {
    name: 'AcpSubagentBrowseError',
    code,
  });
  return {
    isSessionWorking: () => false,
    getSubagentBrowseCapability: () => ({
      version: 1 as const,
      list: true as const,
      read: true as const,
      notifications: true as const,
    }),
    listSubagents: () => Promise.reject(new Error('Unexpected sub-agent list request')),
    readSubagentTranscript: () => Promise.reject(error),
  };
}

describe('sessionRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: { id: 's-new', workspaceId: 'w1' },
    });
  });

  it('dismisses just the identified chat turn', async () => {
    const { caller } = createCaller();
    mockSessionDataService.dismissInferredAction.mockResolvedValueOnce(true);
    await expect(caller.dismissInferredAction({ sessionId: 's', turnId: 'turn' })).resolves.toBe(
      true
    );
    expect(mockSessionDataService.dismissInferredAction).toHaveBeenCalledExactlyOnceWith(
      's',
      'turn'
    );
    await expect(
      caller.dismissInferredAction({ sessionId: 's', turnId: '' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  describe('opening provider history', () => {
    const selection = {
      workspaceId: 'workspace-1',
      provider: 'CLAUDE' as const,
      accountId: 'claude-profile',
      providerSessionId: 'provider-conversation',
      cursor: 'second-page',
    };

    beforeEach(() => {
      mockSessionDataService.listProviderHistory.mockResolvedValue({
        supported: true,
        sessions: [{ sessionId: selection.providerSessionId, title: 'Existing chat' }],
        nextCursor: null,
      });
    });

    it('previews the selected account and worktree without creating a tab or writer', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      const preview = { outcome: 'ready', updates: [], truncated: false };
      mockSessionDataService.readProviderHistoryPreview.mockResolvedValueOnce(preview);
      await expect(caller.previewProviderHistorySession(selection)).resolves.toEqual(preview);
      expect(mockSessionDataService.readProviderHistoryPreview).toHaveBeenCalledExactlyOnceWith({
        provider: 'CLAUDE',
        accountId: 'claude-profile',
        providerSessionId: 'provider-conversation',
        cwd: '/work/example',
        cursor: 'second-page',
      });
      expect(mockSessionDataService.acquireProviderHistorySession).not.toHaveBeenCalled();
      expect(sessionLifecycleService.getOrCreateSessionClient).not.toHaveBeenCalled();
    });

    it('drops replay if the workspace moves before delivery', async () => {
      const { caller, workspaceDataService } = createCaller();
      workspaceDataService.findById
        .mockResolvedValueOnce({ status: 'READY', worktreePath: '/work/example' })
        .mockResolvedValueOnce({ status: 'READY', worktreePath: '/work/moved' });
      mockSessionDataService.readProviderHistoryPreview.mockResolvedValueOnce({
        outcome: 'ready',
        updates: [],
        truncated: false,
      });
      await expect(caller.previewProviderHistorySession(selection)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    });

    it('reports a removed conversation as unavailable and redacts provider errors', async () => {
      const { caller } = createCaller();
      mockSessionDataService.readProviderHistoryPreview
        .mockResolvedValueOnce({ outcome: 'missing' })
        .mockRejectedValueOnce(new Error('private provider path'));
      await expect(caller.previewProviderHistorySession(selection)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(caller.previewProviderHistorySession(selection)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message: 'Could not preview this conversation. Try again or open the conversation.',
      });
    });

    it('revalidates the original account and page, then attaches the stored conversation', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      mockSessionDataService.acquireProviderHistorySession.mockResolvedValue({
        outcome: 'created',
        session: { id: 'session-1' },
      });
      await expect(caller.openProviderHistorySession(selection)).resolves.toEqual({
        id: 'session-1',
      });
      expect(mockSessionDataService.listProviderHistory).toHaveBeenCalledWith({
        provider: 'CLAUDE',
        accountId: 'claude-profile',
        cwd: '/work/example',
        cursor: 'second-page',
      });
      expect(mockSessionDataService.acquireProviderHistorySession).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace-1',
          provider: 'CLAUDE',
          accountId: 'claude-profile',
          providerSessionId: 'provider-conversation',
        })
      );
      expect(sessionLifecycleService.getOrCreateSessionClient).toHaveBeenCalledWith('session-1', {
        attachProviderHistory: expect.any(Function),
        assertCurrent: expect.any(Function),
      });
      expect(sessionLifecycleService.startSession).not.toHaveBeenCalled();
    });

    it('returns an existing tab without starting a competing writer', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      mockSessionDataService.acquireProviderHistorySession.mockResolvedValue({
        outcome: 'existing',
        session: { id: 'session-1' },
      });
      await expect(caller.openProviderHistorySession(selection)).resolves.toEqual({
        id: 'session-1',
      });
      expect(sessionLifecycleService.getOrCreateSessionClient).not.toHaveBeenCalled();
    });

    it('coalesces concurrent opens and excludes uncommitted attachment rows from chat lists', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      const loading = deferred<void>();
      const started = deferred<void>();
      sessionLifecycleService.getOrCreateSessionClient.mockImplementationOnce(async () => {
        started.resolve();
        await loading.promise;
      });
      mockSessionDataService.acquireProviderHistorySession.mockResolvedValue({
        outcome: 'created',
        session: { id: 'session-opening' },
      });
      mockSessionDataService.findAgentSessionsByWorkspaceId.mockResolvedValue([]);

      const first = caller.openProviderHistorySession(selection);
      await started.promise;
      const second = caller.openProviderHistorySession(selection);
      try {
        await expect(caller.listSessions({ workspaceId: selection.workspaceId })).resolves.toEqual(
          []
        );
      } finally {
        loading.resolve();
      }
      await expect(Promise.all([first, second])).resolves.toEqual([
        { id: 'session-opening' },
        { id: 'session-opening' },
      ]);
      expect(sessionLifecycleService.getOrCreateSessionClient).toHaveBeenCalledOnce();
      expect(mockSessionDataService.findAgentSessionsByWorkspaceId).toHaveBeenCalledWith(
        selection.workspaceId,
        { hidePendingProviderHistory: true }
      );
    });

    it('does not start or roll back another opener’s reservation', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      mockSessionDataService.acquireProviderHistorySession.mockResolvedValue({
        outcome: 'attachment_busy',
      });
      await expect(caller.openProviderHistorySession(selection)).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect(sessionLifecycleService.getOrCreateSessionClient).not.toHaveBeenCalled();
      expect(sessionLifecycleService.stopSession).not.toHaveBeenCalled();
      expect(mockSessionDataService.rollbackProviderHistorySession).not.toHaveBeenCalled();
    });

    it('rejects a selection missing from its account and worktree page', async () => {
      const { caller } = createCaller();
      mockSessionDataService.listProviderHistory.mockResolvedValue({
        supported: true,
        sessions: [],
        nextCursor: null,
      });
      await expect(caller.openProviderHistorySession(selection)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(mockSessionDataService.acquireProviderHistorySession).not.toHaveBeenCalled();
    });

    it('rolls back a new tab when the provider refuses to load it', async () => {
      const { caller, sessionLifecycleService } = createCaller();
      mockSessionDataService.acquireProviderHistorySession.mockResolvedValue({
        outcome: 'created',
        session: { id: 'session-held' },
      });
      sessionLifecycleService.getOrCreateSessionClient.mockRejectedValueOnce(
        new Error('Thread is open in another client')
      );
      await expect(caller.openProviderHistorySession(selection)).rejects.toThrow(
        'Thread is open in another client'
      );
      expect(mockSessionDataService.rollbackProviderHistorySession).toHaveBeenCalledWith(
        'session-held'
      );
    });
  });

  it('sends earlier transcript pages with image references instead of bytes', async () => {
    const png = noisePng(4, 4);
    const data = png.toString('base64');
    const { caller, chatImageStore } = createCaller({
      transcriptPage: {
        messages: [
          {
            id: 'u1',
            source: 'user',
            text: 'look',
            timestamp: '2026-11-23T00:00:00.000Z',
            order: 0,
            attachments: [
              {
                id: 'a1',
                name: 'a.png',
                type: 'image/png',
                size: png.length,
                data,
                contentType: 'image',
              },
            ],
          },
        ],
        hasMore: false,
      },
    });

    const page = await caller.readTranscriptPage({ sessionId: 's1', beforeMessageId: 'u2' });

    expect(JSON.stringify(page)).not.toContain(data);
    const ref = page.messages[0]?.attachments?.[0]?.ref;
    expect(ref).toEqual({ id: expect.any(String), size: png.length, width: 4, height: 4 });
    expect(chatImageStore.get(ref?.id ?? '')?.data).toBe(data);
  });

  it('syncs a saved title for a trusted local client', async () => {
    const saved = { id: 's1', name: 'Review API', providerSessionId: 'provider-conversation' };
    const { caller, sessionLifecycleService } = createCaller({
      requestTrust: { remoteAddress: '127.0.0.1', origin: 'http://localhost:3000', isLocal: true },
    });
    mockSessionDataService.updateAgentSession.mockResolvedValueOnce(saved);
    sessionLifecycleService.synchronizeTitle.mockResolvedValueOnce('synced');

    await expect(caller.updateSession({ id: 's1', name: 'Review API' })).resolves.toEqual({
      ...saved,
      providerTitleSync: 'synced',
    });
    expect(sessionLifecycleService.synchronizeTitle).toHaveBeenCalledExactlyOnceWith(saved);
  });

  it('keeps the saved chat name when provider title sync fails', async () => {
    const saved = { id: 's1', name: 'Review API', providerSessionId: 'provider-conversation' };
    const { caller, sessionLifecycleService } = createCaller();
    mockSessionDataService.updateAgentSession.mockResolvedValueOnce(saved);
    sessionLifecycleService.synchronizeTitle.mockRejectedValueOnce(
      new Error('Provider unavailable')
    );

    await expect(caller.updateSession({ id: 's1', name: 'Review API' })).resolves.toEqual({
      ...saved,
      providerTitleSync: 'failed',
    });
    expect(mockSessionDataService.updateAgentSession).toHaveBeenCalledWith('s1', {
      name: 'Review API',
    });
    expect(sessionLifecycleService.synchronizeTitle).toHaveBeenCalledExactlyOnceWith(saved);
  });

  it('lets remote callers rename locally without contacting the provider', async () => {
    const saved = { id: 's1', name: 'Review API', providerSessionId: 'provider-conversation' };
    const { caller, sessionLifecycleService } = createCaller({
      requestTrust: { remoteAddress: '203.0.113.42', isLocal: false },
    });
    mockSessionDataService.updateAgentSession.mockResolvedValueOnce(saved);

    await expect(caller.updateSession({ id: 's1', name: 'Review API' })).resolves.toEqual(saved);
    expect(mockSessionDataService.updateAgentSession).toHaveBeenCalledExactlyOnceWith('s1', {
      name: 'Review API',
    });
    expect(sessionLifecycleService.synchronizeTitle).not.toHaveBeenCalled();
  });

  it('renames an unlinked chat without contacting its provider', async () => {
    const saved = { id: 's1', name: 'Review API', providerSessionId: null };
    const { caller, sessionLifecycleService } = createCaller();
    mockSessionDataService.updateAgentSession.mockResolvedValueOnce(saved);

    await expect(caller.updateSession({ id: 's1', name: 'Review API' })).resolves.toEqual(saved);
    expect(sessionLifecycleService.synchronizeTitle).not.toHaveBeenCalled();
  });

  describe('sub-agent browsing', () => {
    it('waits for parent restoration before checking negotiated browse capability', async () => {
      const { caller, acpRuntimeManager, sessionLifecycleService } = createCaller();
      const restorationStarted = deferred();
      const restoration = deferred<boolean>();
      sessionLifecycleService.ensureSubagentBrowseSession.mockImplementationOnce(() => {
        restorationStarted.resolve();
        return restoration.promise;
      });
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue({
        version: 1,
        list: true,
        read: true,
        notifications: true,
      });
      acpRuntimeManager.listSubagents.mockResolvedValue({ subagents: [], nextCursor: null });

      const result = caller.listSubagents({ sessionId: 'session-1', limit: 50 });
      await restorationStarted.promise;
      expect(sessionLifecycleService.ensureSubagentBrowseSession).toHaveBeenCalledWith('session-1');
      expect(acpRuntimeManager.getSubagentBrowseCapability).not.toHaveBeenCalled();

      restoration.resolve(true);
      await expect(result).resolves.toEqual({
        supported: true,
        subagents: [],
        nextCursor: null,
      });
    });

    it('returns unsupported without calling the adapter when no live capability exists', async () => {
      const { caller, acpRuntimeManager } = createCaller();
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue(null);

      await expect(caller.listSubagents({ sessionId: 'session-1', limit: 50 })).resolves.toEqual({
        supported: false,
      });
      expect(acpRuntimeManager.listSubagents).not.toHaveBeenCalled();
    });

    it('returns a supported empty list', async () => {
      const { caller, acpRuntimeManager } = createCaller();
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue({
        version: 1,
        list: true,
        read: true,
        notifications: true,
      });
      acpRuntimeManager.listSubagents.mockResolvedValue({ subagents: [], nextCursor: null });

      await expect(caller.listSubagents({ sessionId: 'session-1', limit: 50 })).resolves.toEqual({
        supported: true,
        subagents: [],
        nextCursor: null,
      });
    });

    it('forwards list cursors without exposing provider details', async () => {
      const { caller, acpRuntimeManager } = createCaller();
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue({
        version: 1,
        list: true,
        read: true,
        notifications: true,
      });
      acpRuntimeManager.listSubagents.mockResolvedValue({
        subagents: [],
        nextCursor: 'list-cursor-8',
      });

      await caller.listSubagents({
        sessionId: 'session-1',
        cursor: 'list-cursor-7',
        limit: 25,
      });

      expect(acpRuntimeManager.listSubagents).toHaveBeenCalledWith('session-1', {
        cursor: 'list-cursor-7',
        limit: 25,
      });
    });

    it('forwards transcript reads', async () => {
      const { caller, acpRuntimeManager } = createCaller();
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue({
        version: 1,
        list: true,
        read: true,
        notifications: true,
      });
      acpRuntimeManager.readSubagentTranscript.mockResolvedValue({
        projectionBoundary: 'turn',
        updates: [],
        nextCursor: null,
      });

      await expect(
        caller.readSubagentTranscript({
          sessionId: 'session-1',
          subagentId: 'child-1',
          cursor: null,
          limit: 10,
        })
      ).resolves.toEqual({ projectionBoundary: 'turn', updates: [], nextCursor: null });
      expect(acpRuntimeManager.readSubagentTranscript).toHaveBeenCalledWith('session-1', {
        subagentId: 'child-1',
        cursor: null,
        limit: 10,
      });
    });

    it('returns a typed precondition error when transcript browsing is unsupported', async () => {
      const { caller, acpRuntimeManager } = createCaller();
      acpRuntimeManager.getSubagentBrowseCapability.mockReturnValue(null);

      await expect(
        caller.readSubagentTranscript({
          sessionId: 'session-1',
          subagentId: 'child-1',
          cursor: null,
          limit: 10,
        })
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect(acpRuntimeManager.readSubagentTranscript).not.toHaveBeenCalled();
    });

    it('maps an invalid transcript cursor to a safe BAD_REQUEST', async () => {
      const runtime = createSubagentRuntimeManager(
        'INVALID_INPUT',
        'Invalid sub-agent transcript request.'
      );
      const { caller } = createCaller({ acpRuntimeManager: runtime });

      await expect(
        caller.readSubagentTranscript({
          sessionId: 'session-1',
          subagentId: 'child-1',
          cursor: 'invalid',
          limit: 10,
        })
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Invalid sub-agent transcript request.',
      });
    });

    it('maps a foreign child to a safe NOT_FOUND', async () => {
      const runtime = createSubagentRuntimeManager(
        'NOT_FOUND',
        'Sub-agent transcript not found for this session.'
      );
      const { caller } = createCaller({ acpRuntimeManager: runtime });

      await expect(
        caller.readSubagentTranscript({
          sessionId: 'session-1',
          subagentId: 'foreign-child',
          cursor: null,
          limit: 10,
        })
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
        message: 'Sub-agent transcript not found for this session.',
      });
    });

    it('maps a normalized browse error to a safe PRECONDITION_FAILED', async () => {
      const runtime = createSubagentRuntimeManager(
        'PRECONDITION_FAILED',
        'Sub-agent transcript is unavailable because the provider returned an invalid response.'
      );
      const { caller } = createCaller({ acpRuntimeManager: runtime });

      await expect(
        caller.readSubagentTranscript({
          sessionId: 'session-1',
          subagentId: 'child-1',
          cursor: null,
          limit: 10,
        })
      ).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message:
          'Sub-agent transcript is unavailable because the provider returned an invalid response.',
      });
    });
  });

  it('returns quick actions and augments sessions with runtime working state', async () => {
    mockListQuickActions.mockReturnValue([{ id: 'quick-1', title: 'Fix CI' }]);
    mockGetQuickAction.mockReturnValue({ id: 'quick-1', title: 'Fix CI' });
    mockSessionDataService.findAgentSessionsByWorkspaceId.mockResolvedValue([
      { id: 's-working', name: 'A' },
      { id: 's-idle', name: 'B' },
    ]);

    const { caller } = createCaller();

    await expect(caller.listQuickActions()).resolves.toEqual([{ id: 'quick-1', title: 'Fix CI' }]);
    await expect(caller.getQuickAction({ id: 'quick-1' })).resolves.toEqual({
      id: 'quick-1',
      title: 'Fix CI',
    });
    await expect(caller.listSessions({ workspaceId: 'w1' })).resolves.toEqual([
      { id: 's-working', name: 'A', isWorking: true },
      { id: 's-idle', name: 'B', isWorking: false },
    ]);
  });

  it('enforces workspace session limits and creates a session with provider resolution', async () => {
    const { caller, cliHealthService } = createCaller();

    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CODEX
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValueOnce({
      outcome: 'limit_reached',
    });
    await expect(
      caller.createSession({
        workspaceId: 'w1',
        workflow: 'user',
      })
    ).rejects.toThrow('Maximum sessions per workspace (2) reached');

    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValueOnce({
      outcome: 'created',
      session: { id: 's3', workspaceId: 'w1' },
    });

    await expect(
      caller.createSession({
        workspaceId: 'w1',
        workflow: 'user',
        initialMessage: 'Start here',
      })
    ).resolves.toEqual({ id: 's3', workspaceId: 'w1' });

    expect(mockSessionDataService.createAgentSessionWithinWorkspaceLimit).toHaveBeenLastCalledWith({
      workspaceId: 'w1',
      initialMessage: 'Start here',
      name: undefined,
      workflow: 'user',
      model: undefined,
      provider: SessionProvider.CODEX,
      maxSessions: 2,
    });
    expect(mockSessionProviderResolverService.resolveSessionProvider).toHaveBeenCalledWith({
      workspaceId: 'w1',
      explicitProvider: undefined,
    });
    expect(cliHealthService.checkHealth).toHaveBeenCalledWith();
  });

  it('blocks creating a session when the selected provider is unavailable', async () => {
    const { caller, cliHealthService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CODEX
    );
    cliHealthService.checkHealth.mockResolvedValue({
      claude: { isInstalled: true },
      codex: { isInstalled: false, isAuthenticated: false, error: 'Codex CLI is not installed.' },
      github: { isInstalled: true, isAuthenticated: true },
      allHealthy: true,
    });

    await expect(
      caller.createSession({
        workspaceId: 'w1',
        workflow: 'user',
      })
    ).rejects.toThrow('Codex provider is unavailable');
    expect(mockSessionDataService.createAgentSessionWithinWorkspaceLimit).not.toHaveBeenCalled();
  });

  it('creates and starts a session in one mutation', async () => {
    const { caller, sessionLifecycleService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CLAUDE
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: {
        id: 's-started',
        workspaceId: 'w1',
      },
    });
    mockSessionDataService.findAgentSessionById.mockResolvedValue({
      id: 's-started',
      workspaceId: 'w1',
      status: 'RUNNING',
    });

    await expect(
      caller.createAndStartSession({
        workspaceId: 'w1',
        workflow: 'followup',
        name: 'Chat 1',
        initialMessage: 'Stored before start',
        initialPrompt: '',
      })
    ).resolves.toEqual({ id: 's-started', workspaceId: 'w1', status: 'RUNNING' });

    expect(mockSessionDataService.createAgentSessionWithinWorkspaceLimit).toHaveBeenCalledWith(
      expect.objectContaining({ initialMessage: 'Stored before start' })
    );
    expect(sessionLifecycleService.startSession).toHaveBeenCalledWith('s-started', {
      initialPrompt: '',
    });
    expect(mockSessionDataService.deleteAgentSession).not.toHaveBeenCalled();
  });

  it('retains a durably admitted initial prompt when eager startup fails', async () => {
    const { caller, sessionLifecycleService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CLAUDE
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: { id: 'retained' },
    });
    mockSessionDataService.findAgentSessionById.mockResolvedValue({
      id: 'retained',
      status: 'FAILED',
    });
    sessionLifecycleService.startSession.mockRejectedValue(new Error('runtime unavailable'));
    await expect(
      caller.createAndStartSession({
        workspaceId: 'w1',
        workflow: 'followup',
        initialPrompt: 'Do this once',
      })
    ).resolves.toMatchObject({ id: 'retained' });
    expect(mockSessionDataService.createAgentSessionWithinWorkspaceLimit).toHaveBeenCalledWith(
      expect.objectContaining({ initialMessage: 'Do this once' })
    );
    expect(sessionLifecycleService.startSession).toHaveBeenCalledWith('retained', {
      initialPrompt: '',
    });
    expect(mockSessionDataService.deleteAgentSession).not.toHaveBeenCalled();
  });

  it('deletes a newly created session when startup fails', async () => {
    const startupError = new Error('Runtime failed to start');
    const { caller, sessionLifecycleService, sessionDomainService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CLAUDE
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: {
        id: 's-orphan',
        workspaceId: 'w1',
      },
    });
    sessionLifecycleService.startSession.mockRejectedValue(startupError);

    await expect(
      caller.createAndStartSession({
        workspaceId: 'w1',
        workflow: 'followup',
        name: 'Chat 1',
        initialPrompt: '',
      })
    ).rejects.toThrow('Runtime failed to start');

    expect(sessionLifecycleService.stopSession).toHaveBeenCalledWith('s-orphan', {
      cleanupTransientRatchetSession: false,
      recordLifecycleEvent: false,
    });
    expect(sessionDomainService.clearSession).toHaveBeenCalledWith('s-orphan');
    expect(mockSessionDataService.deleteAgentSession).toHaveBeenCalledWith('s-orphan');
  });

  it('marks the created session failed when startup rollback deletion fails', async () => {
    const startupError = new Error('Runtime failed to start');
    const { caller, sessionLifecycleService, sessionDomainService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CLAUDE
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: {
        id: 's-cleanup-fails',
        workspaceId: 'w1',
      },
    });
    sessionLifecycleService.startSession.mockRejectedValue(startupError);
    sessionLifecycleService.stopSession.mockRejectedValue(new Error('Stop failed'));
    mockSessionDataService.deleteAgentSession.mockRejectedValue(new Error('Delete failed'));

    await expect(
      caller.createAndStartSession({
        workspaceId: 'w1',
        workflow: 'followup',
        name: 'Chat 1',
      })
    ).rejects.toThrow('Runtime failed to start');

    expect(sessionDomainService.clearSession).toHaveBeenCalledWith('s-cleanup-fails');
    expect(mockSessionDataService.deleteAgentSession).toHaveBeenCalledWith('s-cleanup-fails');
    expect(mockSessionDataService.updateAgentSession).toHaveBeenCalledWith('s-cleanup-fails', {
      status: SessionStatus.FAILED,
      providerProcessPid: null,
      providerMetadata: {
        rollbackReason: 'startup_failed_after_create',
      },
    });
  });

  it('preserves startup errors even when rollback repair also fails', async () => {
    const startupError = new Error('Runtime failed to start');
    const { caller, sessionLifecycleService, sessionDomainService } = createCaller();
    mockSessionProviderResolverService.resolveSessionProvider.mockResolvedValue(
      SessionProvider.CLAUDE
    );
    mockSessionDataService.createAgentSessionWithinWorkspaceLimit.mockResolvedValue({
      outcome: 'created',
      session: {
        id: 's-repair-fails',
        workspaceId: 'w1',
      },
    });
    sessionLifecycleService.startSession.mockRejectedValue(startupError);
    mockSessionDataService.deleteAgentSession.mockRejectedValue(new Error('Delete failed'));
    mockSessionDataService.updateAgentSession.mockRejectedValue(new Error('Update failed'));

    await expect(
      caller.createAndStartSession({
        workspaceId: 'w1',
        workflow: 'followup',
        name: 'Chat 1',
      })
    ).rejects.toThrow('Runtime failed to start');

    expect(sessionDomainService.clearSession).toHaveBeenCalledWith('s-repair-fails');
    expect(mockSessionDataService.deleteAgentSession).toHaveBeenCalledWith('s-repair-fails');
    expect(mockSessionDataService.updateAgentSession).toHaveBeenCalledWith('s-repair-fails', {
      status: SessionStatus.FAILED,
      providerProcessPid: null,
      providerMetadata: {
        rollbackReason: 'startup_failed_after_create',
      },
    });
  });

  it('keeps the AgentSession and in-memory state when transcript archival fails', async () => {
    const { caller, sessionLifecycleService, sessionDomainService } = createCaller();
    mockSessionDataService.deleteAgentSession.mockResolvedValue({ deleted: true });
    sessionLifecycleService.persistClosedSession.mockRejectedValueOnce(
      new Error('Provider history is unavailable')
    );
    await expect(caller.deleteSession({ id: 's1' })).rejects.toThrow(
      'Provider history is unavailable'
    );
    expect(mockSessionDataService.deleteAgentSession).not.toHaveBeenCalled();
    expect(sessionDomainService.clearSession).not.toHaveBeenCalled();

    await expect(caller.deleteSession({ id: 's1' })).resolves.toMatchObject({
      storageScope: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(mockSessionDataService.deleteAgentSession).toHaveBeenCalledWith('s1');
  });

  it('handles start/stop/delete flows and terminal session procedures', async () => {
    const { caller, sessionLifecycleService, sessionDomainService } = createCaller();
    mockSessionDataService.findAgentSessionById.mockResolvedValue({ id: 's1' });
    mockSessionDataService.deleteAgentSession.mockResolvedValue({ deleted: true });
    mockSessionDataService.findTerminalSessionsByWorkspaceId.mockResolvedValue([{ id: 't1' }]);
    mockSessionDataService.findTerminalSessionById.mockResolvedValue({ id: 't1' });
    mockSessionDataService.createTerminalSession.mockResolvedValue({ id: 't2' });
    mockSessionDataService.updateTerminalSession.mockResolvedValue({ id: 't2', name: 'renamed' });
    mockSessionDataService.deleteTerminalSession.mockResolvedValue({ deleted: true });

    await caller.startSession({ id: 's1', initialPrompt: 'hello' });
    await caller.stopSession({ id: 's1' });
    await caller.deleteSession({ id: 's1' });

    expect(sessionLifecycleService.startSession).toHaveBeenCalledWith('s1', {
      initialPrompt: 'hello',
    });
    expect(sessionLifecycleService.stopSession).toHaveBeenCalledWith('s1', {
      cleanupTransientRatchetSession: false,
      reason: 'USER_STOP',
    });
    expect(sessionLifecycleService.persistClosedSession).toHaveBeenCalledWith('s1');
    expect(sessionLifecycleService.stopSession).toHaveBeenCalledWith('s1', {
      cleanupTransientRatchetSession: false,
      reason: 'SESSION_CLOSED',
    });
    expect(sessionDomainService.clearSession).toHaveBeenCalledWith('s1');
    expect(sessionLifecycleService.stopSession.mock.invocationCallOrder[1]).toBeLessThan(
      sessionLifecycleService.persistClosedSession.mock.invocationCallOrder[0]!
    );
    expect(sessionLifecycleService.persistClosedSession.mock.invocationCallOrder[0]).toBeLessThan(
      sessionDomainService.clearSession.mock.invocationCallOrder[0]!
    );
    expect(sessionDomainService.clearSession.mock.invocationCallOrder[0]).toBeLessThan(
      mockSessionDataService.deleteAgentSession.mock.invocationCallOrder[0]!
    );

    await expect(caller.listTerminalSessions({ workspaceId: 'w1' })).resolves.toEqual([
      { id: 't1' },
    ]);
    await expect(caller.getTerminalSession({ id: 't1' })).resolves.toEqual({ id: 't1' });
    await expect(caller.createTerminalSession({ workspaceId: 'w1' })).resolves.toEqual({
      id: 't2',
    });
    await expect(caller.updateTerminalSession({ id: 't2', name: 'renamed' })).resolves.toEqual({
      id: 't2',
      name: 'renamed',
    });
    await expect(caller.deleteTerminalSession({ id: 't2' })).resolves.toEqual({ deleted: true });
  });
});
