import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { factoryReleaseChecker } from '@/backend/lib/factory-update';
import history from '@/shared/testing/recovery-periodic-history-v8.fixture.json';

const mockCheckUpdates = vi.hoisted(() => vi.fn());
const mockRequestUpdate = vi.hoisted(() => vi.fn());
const mockCancelUpdate = vi.hoisted(() => vi.fn());
const mockExportData = vi.hoisted(() => vi.fn());
const mockImportData = vi.hoisted(() => vi.fn());
const mockRemoveOrphanedWorktrees = vi.hoisted(() => vi.fn());
const mockRemoveArchivedBranches = vi.hoisted(() => vi.fn());
const mockRemoveArchivedRefs = vi.hoisted(() => vi.fn());
const mockDecisionLogList = vi.hoisted(() => vi.fn());
const mockFindAgentSessionsByIds = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>[]>>(async () => [])
);
const mockFindAgentSessionsWithPid = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>[]>>(async () => [])
);
const mockFindBusiestWorkspaceSessionSlots = vi.hoisted(() =>
  vi.fn<() => Promise<{ workspaceId: string; slotCount: number } | null>>(async () => null)
);
const mockFindTerminalSessionsWithPid = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>[]>>(async () => [])
);
const mockFindWorkspacesByIdsWithProject = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>[]>>(async () => [])
);
const mockMergeAgentSessions = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Record<string, unknown>[]>()
);
const mockBuildAgentProcesses = vi.hoisted(() =>
  vi.fn<
    (...args: unknown[]) => {
      agentProcesses: Record<string, unknown>[];
      orphanedSessionIds: string[];
    }
  >()
);
const mockReadFilteredLogEntriesPage = vi.hoisted(() => vi.fn());
const mockGetLogFilePath = vi.hoisted(() => vi.fn());
const mockStat = vi.hoisted(() => vi.fn());
const mockFsRead = vi.hoisted(() => vi.fn());
const mockFsClose = vi.hoisted(() => vi.fn());
const mockOpen = vi.hoisted(() => vi.fn());

vi.mock('node:fs/promises', () => ({
  stat: (...args: unknown[]) => mockStat(...args),
  open: (...args: unknown[]) => mockOpen(...args),
}));

vi.mock('./admin-active-processes', () => ({
  mergeAgentSessions: (...args: unknown[]) => mockMergeAgentSessions(...args),
  buildAgentProcesses: (...args: unknown[]) => mockBuildAgentProcesses(...args),
}));

vi.mock('./log-file-reader', () => ({
  readFilteredLogEntriesPage: (...args: unknown[]) => mockReadFilteredLogEntriesPage(...args),
}));

import { adminRouter } from './admin.trpc';
import type { Context } from './trpc';

function createCaller(
  requestTrust?: Context['requestTrust'],
  releaseCheck = { enabled: true, registryUrl: 'https://registry.npmjs.org' }
) {
  const rateLimiter = {
    getApiUsageStats: vi.fn(() => ({
      requestsLastMinute: 2,
      requestsLastHour: 20,
      totalRequests: 200,
      queueDepth: 0,
      isRateLimited: false,
    })),
    updateConfig: vi.fn(),
    getConfig: vi.fn(() => ({
      claudeRequestsPerMinute: 10,
      claudeRequestsPerHour: 100,
    })),
    getUsageByAgent: vi.fn(
      () =>
        new Map([
          ['agent-1', 42],
          ['agent-2', 7],
        ])
    ),
    getUsageByTopLevelTask: vi.fn(() => new Map([['task-1', 11]])),
    resetUsageStats: vi.fn(),
  };

  const sessionLifecycleService = {
    stopSession: vi.fn(async () => undefined),
  };

  const cliHealthService = {
    checkHealth: vi.fn((forceRefresh: boolean) => ({
      forceRefresh,
      allHealthy: true,
    })),
    upgradeProviderCLI: vi.fn((provider: 'CLAUDE' | 'CODEX') =>
      Promise.reject(new Error(`${provider} is managed by Factory Factory`))
    ),
  };

  const terminalService = {
    getAllTerminals: vi.fn<() => Record<string, unknown>[]>(() => []),
    refreshResourceUsage: vi.fn(() => Promise.resolve()),
  };

  const acpRuntimeManager = {
    getAllActiveProcesses: vi.fn<() => Record<string, unknown>[]>(() => []),
    isSessionRunning: vi.fn(() => true),
  };

  const ratchetService = {
    checkAllWorkspaces: vi.fn(async () => ({
      checked: 3,
      stateChanges: 1,
      actionsTriggered: 2,
    })),
  };

  const hostMetricsService = {
    getHistoryAfter: vi.fn((after?: number) => {
      const window = [
        { at: 1, cpuPercent: 10, memoryPercent: 33 },
        { at: 2, cpuPercent: 12, memoryPercent: 34 },
      ];
      return Promise.resolve(
        after === undefined
          ? { samples: window, since: null, oldestAt: 1 }
          : { samples: window.filter((sample) => sample.at > after), since: after, oldestAt: 1 }
      );
    }),
  };

  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };

  const caller = adminRouter.createCaller({
    requestTrust,
    appContext: {
      services: {
        applicationUpdateService: {
          checkUpdates: mockCheckUpdates,
          requestUpdate: mockRequestUpdate,
          cancelUpdate: mockCancelUpdate,
        },
        configService: {
          getSystemConfig: () => ({
            nodeEnv: 'test',
          }),
          getAppVersion: () => '0.3.6',
          getReleaseCheckConfig: () => releaseCheck,
          getCorsConfig: () => ({ allowedOrigins: ['http://localhost:3000'] }),
        },
        serverInstanceService: {
          getPort: () => 3111,
        },
        rateLimiter,
        cliHealthService,
        acpRuntimeManager,
        terminalService,
        hostMetricsService,
        ratchetService,
        sessionLifecycleService,
        dataBackupService: {
          exportData: (...args: unknown[]) => mockExportData(...args),
          importData: (...args: unknown[]) => mockImportData(...args),
        },
        orphanedWorktreeService: {
          removeOrphanedWorktrees: (...args: unknown[]) => mockRemoveOrphanedWorktrees(...args),
        },
        archivedBranchCleanupService: {
          removeBranches: (...args: unknown[]) => mockRemoveArchivedBranches(...args),
        },
        archivedRefCleanupService: {
          removeRefs: (...args: unknown[]) => mockRemoveArchivedRefs(...args),
        },
        decisionLogQueryService: {
          list: (...args: unknown[]) => mockDecisionLogList(...args),
        },
        sessionDataService: {
          findAgentSessionsByIds: mockFindAgentSessionsByIds,
          findAgentSessionsWithPid: mockFindAgentSessionsWithPid,
          findBusiestWorkspaceSessionSlots: mockFindBusiestWorkspaceSessionSlots,
        },
        terminalSessionService: {
          listPidBackedSessions: mockFindTerminalSessionsWithPid,
        },
        workspaceDataService: {
          findByIdsWithProject: mockFindWorkspacesByIdsWithProject,
        },
        createLogger: () => logger,
        getLogFilePath: (...args: unknown[]) => mockGetLogFilePath(...args),
      },
    },
  } as never);

  return {
    caller,
    rateLimiter,
    sessionLifecycleService,
    cliHealthService,
    acpRuntimeManager,
    terminalService,
    hostMetricsService,
    logger,
  };
}

describe('adminRouter', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['0.3.7', true],
    ['0.3.6', false],
    ['0.3.5', false],
    [null, false],
  ])(
    'reports update availability for registry version %s',
    async (latestVersion, updateAvailable) => {
      vi.spyOn(factoryReleaseChecker, 'getLatestVersion').mockResolvedValue(latestVersion);
      const { caller } = createCaller();
      await expect(caller.checkFactoryUpdate()).resolves.toEqual({
        currentVersion: '0.3.6',
        latestVersion,
        updateAvailable,
      });
    }
  );

  it('asks the configured registry for the legacy update query', async () => {
    const latest = vi.spyOn(factoryReleaseChecker, 'getLatestVersion').mockResolvedValue('0.3.7');
    const { caller } = createCaller(undefined, {
      enabled: true,
      registryUrl: 'http://127.0.0.1:4873',
    });
    await caller.checkFactoryUpdate();
    expect(latest).toHaveBeenCalledWith(expect.any(Function), 'http://127.0.0.1:4873');
  });

  it('answers the legacy update query without the registry while checks are off', async () => {
    const latest = vi.spyOn(factoryReleaseChecker, 'getLatestVersion').mockResolvedValue('0.3.7');
    const { caller } = createCaller(undefined, {
      enabled: false,
      registryUrl: 'https://registry.npmjs.org',
    });
    await expect(caller.checkFactoryUpdate()).resolves.toEqual({
      currentVersion: '0.3.6',
      latestVersion: null,
      updateAvailable: false,
    });
    expect(latest).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();

    mockMergeAgentSessions.mockReturnValue([]);
    mockBuildAgentProcesses.mockReturnValue({
      agentProcesses: [],
      orphanedSessionIds: [],
    });

    mockGetLogFilePath.mockReturnValue('/tmp/server.log');
    mockReadFilteredLogEntriesPage.mockResolvedValue({
      entries: [],
      total: 0,
      totalIsExact: true,
      hasMore: false,
    });

    mockStat.mockResolvedValue({ size: 0 });
    mockFsRead.mockResolvedValue({ bytesRead: 0 });
    mockFsClose.mockResolvedValue(undefined);
    mockOpen.mockResolvedValue({
      stat: (...args: unknown[]) => mockStat(...args),
      read: (...args: unknown[]) => mockFsRead(...args),
      close: (...args: unknown[]) => mockFsClose(...args),
    });
  });

  it('returns server info and system stats', async () => {
    const { caller } = createCaller();
    await expect(caller.getServerInfo()).resolves.toEqual({
      backendPort: 3111,
      environment: 'test',
      version: '0.3.6',
    });
    await expect(caller.getSystemStats()).resolves.toEqual({
      apiUsage: expect.objectContaining({ totalRequests: 200 }),
      environment: 'test',
    });
  });

  it('returns the whole host load window to a first read', async () => {
    const { caller, hostMetricsService } = createCaller();

    await expect(caller.getHostMetrics()).resolves.toEqual({
      samples: [
        { at: 1, cpuPercent: 10, memoryPercent: 33 },
        { at: 2, cpuPercent: 12, memoryPercent: 34 },
      ],
      since: null,
      oldestAt: 1,
    });
    expect(hostMetricsService.getHistoryAfter).toHaveBeenCalledWith(undefined);
  });

  it("passes the reader's latest sample time so only newer samples are sent", async () => {
    const { caller, hostMetricsService } = createCaller();

    await expect(caller.getHostMetrics({ after: 1 })).resolves.toEqual({
      samples: [{ at: 2, cpuPercent: 12, memoryPercent: 34 }],
      since: 1,
      oldestAt: 1,
    });
    expect(hostMetricsService.getHistoryAfter).toHaveBeenCalledWith(1);
  });

  it.each([-1, 1.5, Number.NaN])('rejects a host load cursor of %s', async (after) => {
    const { caller, hostMetricsService } = createCaller();

    await expect(caller.getHostMetrics({ after })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(hostMetricsService.getHistoryAfter).not.toHaveBeenCalled();
  });

  it('updates and reports rate limiting data', async () => {
    const { caller, rateLimiter } = createCaller();

    await expect(
      caller.updateRateLimits({
        claudeRequestsPerMinute: 33,
        claudeRequestsPerHour: 333,
      })
    ).resolves.toEqual({
      success: true,
      newConfig: {
        claudeRequestsPerMinute: 10,
        claudeRequestsPerHour: 100,
      },
    });
    expect(rateLimiter.updateConfig).toHaveBeenCalledWith({
      claudeRequestsPerMinute: 33,
      claudeRequestsPerHour: 333,
    });

    await expect(caller.getApiUsageByAgent()).resolves.toEqual({
      byAgent: {
        'agent-1': 42,
        'agent-2': 7,
      },
      byTopLevelTask: {
        'task-1': 11,
      },
    });

    await expect(caller.resetApiUsageStats()).resolves.toEqual({
      success: true,
      message: 'API usage statistics reset',
    });
    expect(rateLimiter.resetUsageStats).toHaveBeenCalledTimes(1);
  });

  it('handles health checks, decision-log export, data import/export, and session stop', async () => {
    const { caller, acpRuntimeManager, sessionLifecycleService } = createCaller();
    const logDate = new Date('2026-02-10T00:00:00.000Z');
    mockDecisionLogList.mockResolvedValue([
      {
        id: 'log-1',
        agentId: 'agent-1',
        decision: 'ship',
        reasoning: 'looks good',
        context: { source: 'test' },
        timestamp: logDate,
      },
    ]);
    mockExportData.mockResolvedValue({ ok: true });
    mockImportData.mockResolvedValue({ imported: 3, skipped: 0 });

    await expect(caller.checkCLIHealth()).resolves.toEqual({
      forceRefresh: false,
      allHealthy: true,
    });
    await expect(caller.checkCLIHealth({ forceRefresh: true })).resolves.toEqual({
      forceRefresh: true,
      allHealthy: true,
    });
    for (const provider of ['CLAUDE', 'CODEX'] as const) {
      await expect(caller.upgradeProviderCLI({ provider })).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: `${provider} is managed by Factory Factory`,
      });
    }

    await expect(
      caller.exportDecisionLogs({
        since: '2026-02-01T00:00:00.000Z',
        limit: 100,
      })
    ).resolves.toEqual({
      count: 1,
      logs: [
        {
          id: 'log-1',
          agentId: 'agent-1',
          decision: 'ship',
          reasoning: 'looks good',
          context: { source: 'test' },
          timestamp: logDate.toISOString(),
        },
      ],
    });

    await expect(caller.exportDecisionLogs({})).resolves.toEqual({
      count: 1,
      logs: [
        {
          id: 'log-1',
          agentId: 'agent-1',
          decision: 'ship',
          reasoning: 'looks good',
          context: { source: 'test' },
          timestamp: logDate.toISOString(),
        },
      ],
    });

    await expect(caller.exportData()).resolves.toEqual({ ok: true });
    expect(mockExportData).toHaveBeenCalledWith('0.3.6');

    await expect(
      caller.importData({
        meta: {
          exportedAt: '2026-02-10T10:00:00.000Z',
          version: '0.3.6',
          schemaVersion: 4,
        },
        data: {
          projects: [],
          workspaces: [],
          agentSessions: [],
          terminalSessions: [],
          userSettings: null,
        },
      })
    ).resolves.toEqual({
      success: true,
      results: { imported: 3, skipped: 0 },
    });

    await expect(caller.triggerRatchetCheck()).resolves.toEqual({
      success: true,
      checked: 3,
      stateChanges: 1,
      actionsTriggered: 2,
    });

    await expect(caller.stopSession({ sessionId: 's-1' })).resolves.toEqual({ wasRunning: true });
    expect(acpRuntimeManager.isSessionRunning).toHaveBeenCalledWith('s-1');
    expect(sessionLifecycleService.stopSession).toHaveBeenCalledWith('s-1');
  });

  it('wraps provider upgrade failures as tRPC errors', async () => {
    const { caller, cliHealthService } = createCaller();
    cliHealthService.upgradeProviderCLI.mockRejectedValueOnce(new Error('upgrade failed'));

    await expect(caller.upgradeProviderCLI({ provider: 'CLAUDE' })).rejects.toMatchObject({
      message: 'upgrade failed',
    });
  });

  it('returns active process summaries and logs orphaned ACP sessions', async () => {
    const { caller, acpRuntimeManager, terminalService, logger } = createCaller();
    const createdAt = new Date('2026-02-10T10:00:00.000Z');
    acpRuntimeManager.getAllActiveProcesses.mockReturnValue([
      { sessionId: 's-1', pid: 101, status: 'running' },
      { sessionId: 's-orphan', pid: 999, status: 'running' },
    ]);
    terminalService.getAllTerminals.mockReturnValue([
      {
        id: 'terminal-1',
        workspaceId: 'w-terminal',
        pid: 300,
        cols: 120,
        rows: 40,
        createdAt,
        resourceUsage: { cpu: 0.2, memory: 1_048_576 },
      },
    ]);

    mockFindAgentSessionsByIds.mockResolvedValue([{ id: 'db-s-1', workspaceId: 'w-agent' }]);
    mockFindAgentSessionsWithPid.mockResolvedValue([{ id: 'db-s-stale', workspaceId: 'w-agent' }]);
    // Idle chats without a process still hold slots, so the busiest workspace may list no process.
    mockFindBusiestWorkspaceSessionSlots.mockResolvedValue({ workspaceId: 'w-idle', slotCount: 3 });
    mockFindTerminalSessionsWithPid.mockResolvedValue([
      { id: 'terminal-session-1', workspaceId: 'w-terminal', pid: 300 },
    ]);
    mockFindWorkspacesByIdsWithProject.mockResolvedValue([
      {
        id: 'w-agent',
        name: 'Agent Workspace',
        branchName: 'feature/agent',
        project: { slug: 'agent-project' },
      },
      {
        id: 'w-terminal',
        name: 'Terminal Workspace',
        branchName: 'feature/terminal',
        project: { slug: 'terminal-project' },
      },
      { id: 'w-idle', name: 'Idle Workspace', branchName: null, project: { slug: 'idle-project' } },
    ]);
    mockMergeAgentSessions.mockReturnValue([{ id: 'db-s-1', workspaceId: 'w-agent' }]);
    mockBuildAgentProcesses.mockReturnValue({
      agentProcesses: [{ sessionId: 's-1' }],
      orphanedSessionIds: ['s-orphan'],
    });

    await expect(caller.getActiveProcesses()).resolves.toEqual({
      agent: [{ sessionId: 's-1' }],
      terminal: [
        {
          terminalId: 'terminal-1',
          workspaceId: 'w-terminal',
          workspaceName: 'Terminal Workspace',
          workspaceBranch: 'feature/terminal',
          projectSlug: 'terminal-project',
          pid: 300,
          cols: 120,
          rows: 40,
          createdAt,
          dbSessionId: 'terminal-session-1',
          cpuPercent: 0.2,
          memoryBytes: 1_048_576,
        },
      ],
      summary: {
        totalAgent: 1,
        totalTerminal: 1,
        total: 2,
        busiestWorkspace: {
          workspaceId: 'w-idle',
          workspaceName: 'Idle Workspace',
          projectSlug: 'idle-project',
          sessionCount: 3,
        },
      },
    });

    expect(mockFindWorkspacesByIdsWithProject).toHaveBeenCalledWith(
      expect.arrayContaining(['w-agent', 'w-terminal', 'w-idle'])
    );
    expect(logger.warn).toHaveBeenCalledWith('Found in-memory ACP process without DB record', {
      sessionId: 's-orphan',
      pid: 999,
      status: 'running',
    });
  });

  it('reports no busiest workspace when no workspace holds a session slot', async () => {
    const { caller, acpRuntimeManager, terminalService } = createCaller();
    acpRuntimeManager.getAllActiveProcesses.mockReturnValue([]);
    terminalService.getAllTerminals.mockReturnValue([]);
    mockFindAgentSessionsByIds.mockResolvedValue([]);
    mockFindAgentSessionsWithPid.mockResolvedValue([]);
    mockFindBusiestWorkspaceSessionSlots.mockResolvedValue(null);
    mockFindTerminalSessionsWithPid.mockResolvedValue([]);
    mockFindWorkspacesByIdsWithProject.mockResolvedValue([]);
    mockMergeAgentSessions.mockReturnValue([]);
    mockBuildAgentProcesses.mockReturnValue({ agentProcesses: [], orphanedSessionIds: [] });

    await expect(caller.getActiveProcesses()).resolves.toMatchObject({
      summary: { total: 0, busiestWorkspace: null },
    });
  });

  it('returns parsed logs and falls back when reading fails', async () => {
    const { caller } = createCaller();
    const since = '2026-01-01T00:00:00.000Z';
    const until = '2026-02-01T00:00:00.000Z';
    mockReadFilteredLogEntriesPage.mockResolvedValueOnce({
      entries: [{ timestamp: '2026-01-15T00:00:00.000Z', level: 'error', message: 'boom' }],
      total: 1,
      totalIsExact: true,
      hasMore: false,
    });

    await expect(
      caller.getLogs({
        search: 'Boom',
        level: 'error',
        since,
        until,
        limit: 20,
        offset: 2,
      })
    ).resolves.toEqual({
      entries: [{ timestamp: '2026-01-15T00:00:00.000Z', level: 'error', message: 'boom' }],
      total: 1,
      totalIsExact: true,
      hasMore: false,
      filePath: '/tmp/server.log',
    });

    expect(mockReadFilteredLogEntriesPage).toHaveBeenCalledWith(
      '/tmp/server.log',
      {
        level: 'error',
        search: 'boom',
        sinceMs: new Date(since).getTime(),
        untilMs: new Date(until).getTime(),
      },
      {
        limit: 20,
        offset: 2,
      }
    );

    mockReadFilteredLogEntriesPage.mockRejectedValueOnce(new Error('missing log file'));
    await expect(caller.getLogs({})).resolves.toEqual({
      entries: [],
      total: 0,
      totalIsExact: false,
      hasMore: false,
      filePath: '/tmp/server.log',
    });
  });

  it('downloads truncated log content and returns empty content on read errors', async () => {
    const { caller } = createCaller();
    const maxBytes = 10 * 1024 * 1024;

    mockStat.mockResolvedValueOnce({ size: maxBytes + 5 });
    mockFsRead.mockImplementationOnce((buffer: Buffer) => {
      buffer.fill('x');
      buffer.write('drop-this-line\nkept-content', 0, 'utf-8');
      return { bytesRead: buffer.length };
    });
    await expect(caller.downloadLogFile()).resolves.toContain('kept-content');
    expect(mockFsClose).toHaveBeenCalledTimes(1);

    mockStat.mockRejectedValueOnce(new Error('missing'));
    await expect(caller.downloadLogFile()).resolves.toBe('');
  });
});

describe('backup import trust boundary', () => {
  const input = {
    meta: { exportedAt: '2026-09-16T00:00:00.000Z', version: '0.4.8', schemaVersion: 4 as const },
    data: {
      projects: [],
      workspaces: [],
      agentSessions: [],
      terminalSessions: [],
      userSettings: null,
    },
  };

  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
  ])('rejects import from an untrusted request: %j', async (trust) => {
    const { caller } = createCaller(trust);
    mockImportData.mockClear();
    await expect(caller.importData(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockImportData).not.toHaveBeenCalled();
  });

  it('allows import from a trusted local client', async () => {
    const { caller } = createCaller({
      remoteAddress: '127.0.0.1',
      isLocal: true,
      origin: 'http://localhost:3000',
    });
    mockImportData.mockResolvedValue({ imported: 0 });
    await expect(caller.importData(input)).resolves.toMatchObject({ success: true });
    expect(mockImportData).toHaveBeenCalledWith({
      ...input,
      meta: { ...input.meta, schemaVersion: 6 },
      data: { ...input.data, codexAccounts: [] },
    });
  });
});

describe('orphaned worktree removal trust boundary', () => {
  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
  ])('rejects removal from an untrusted request: %j', async (trust) => {
    const { caller } = createCaller(trust);
    mockRemoveOrphanedWorktrees.mockClear();
    await expect(caller.removeOrphanedWorktrees()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockRemoveOrphanedWorktrees).not.toHaveBeenCalled();
  });

  it('allows removal from a trusted local client', async () => {
    const { caller } = createCaller({
      remoteAddress: '127.0.0.1',
      isLocal: true,
      origin: 'http://localhost:3000',
    });
    mockRemoveOrphanedWorktrees.mockResolvedValue({ removed: ['/wt/workspace-1'], failed: [] });
    await expect(caller.removeOrphanedWorktrees()).resolves.toEqual({
      removed: ['/wt/workspace-1'],
      failed: [],
    });
  });
});

describe('archived branch removal', () => {
  const sha = 'a'.repeat(40);
  const trusted = { remoteAddress: '127.0.0.1', isLocal: true, origin: 'http://localhost:3000' };

  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
  ])('rejects removal from an untrusted request: %j', async (trust) => {
    const { caller } = createCaller(trust);
    mockRemoveArchivedBranches.mockClear();
    await expect(
      caller.removeArchivedBranches({ branches: [{ projectId: 'p1', name: 'user/x', sha }] })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockRemoveArchivedBranches).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'an empty list', branches: [] },
    { label: 'an abbreviated SHA', branches: [{ projectId: 'p1', name: 'user/x', sha: 'abc123' }] },
    { label: 'an empty name', branches: [{ projectId: 'p1', name: '', sha }] },
  ])('rejects $label before calling the service', async ({ branches }) => {
    const { caller } = createCaller(trusted);
    mockRemoveArchivedBranches.mockClear();
    await expect(caller.removeArchivedBranches({ branches })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(mockRemoveArchivedBranches).not.toHaveBeenCalled();
  });

  it('passes the listed branches to the service from a trusted local client', async () => {
    const { caller } = createCaller(trusted);
    const branches = [{ projectId: 'p1', name: 'user/x', sha }];
    const result = { removed: [{ ...branches[0], pinRef: 'refs/factory-factory/x' }] };
    mockRemoveArchivedBranches.mockResolvedValue({ ...result, skipped: [], failed: [] });
    await expect(caller.removeArchivedBranches({ branches })).resolves.toEqual({
      ...result,
      skipped: [],
      failed: [],
    });
    expect(mockRemoveArchivedBranches).toHaveBeenCalledWith(branches);
  });
});

describe('archived ref removal', () => {
  const sha = 'a'.repeat(40);
  const ref = 'refs/factory-factory/archive/ws-1';
  const trusted = { remoteAddress: '127.0.0.1', isLocal: true, origin: 'http://localhost:3000' };

  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
  ])('rejects removal from an untrusted request: %j', async (trust) => {
    const { caller } = createCaller(trust);
    mockRemoveArchivedRefs.mockClear();
    await expect(
      caller.removeArchivedRefs({ refs: [{ projectId: 'p1', ref, sha, tier: 'REDUNDANT' }] })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockRemoveArchivedRefs).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'an empty list', refs: [] },
    {
      label: 'a branch',
      refs: [{ projectId: 'p1', ref: 'refs/heads/main', sha, tier: 'REDUNDANT' }],
    },
    {
      label: 'another app-private ref',
      refs: [{ projectId: 'p1', ref: 'refs/factory-factory/review/pr-1', sha, tier: 'REDUNDANT' }],
    },
    {
      label: 'a path escape',
      refs: [
        {
          projectId: 'p1',
          ref: 'refs/factory-factory/archive/../heads/main',
          sha,
          tier: 'REDUNDANT',
        },
      ],
    },
    {
      label: 'an abbreviated SHA',
      refs: [{ projectId: 'p1', ref, sha: 'abc123', tier: 'REDUNDANT' }],
    },
    { label: 'an unknown tier', refs: [{ projectId: 'p1', ref, sha, tier: 'ANY' }] },
  ])('rejects $label before calling the service', async ({ refs }) => {
    const { caller } = createCaller(trusted);
    mockRemoveArchivedRefs.mockClear();
    await expect(caller.removeArchivedRefs({ refs } as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(mockRemoveArchivedRefs).not.toHaveBeenCalled();
  });

  it('passes the listed refs to the service from a trusted local client', async () => {
    const { caller } = createCaller(trusted);
    const refs = [
      { projectId: 'p1', ref, sha, tier: 'REDUNDANT' as const },
      {
        projectId: 'p1',
        ref: `refs/factory-factory/deleted-branches/user_2Fx/${sha}`,
        sha,
        tier: 'UNIQUE_WORK' as const,
      },
    ];
    const result = { removed: [{ projectId: 'p1', ref }], skipped: [], failed: [] };
    mockRemoveArchivedRefs.mockResolvedValue(result);
    await expect(caller.removeArchivedRefs({ refs })).resolves.toEqual(result);
    expect(mockRemoveArchivedRefs).toHaveBeenCalledWith(refs);
  });
});

it.each(['periodicTaskId', 'workspaceId', 'launchSnapshot', 'undefined', 'marker'] as const)(
  'rejects raw periodic history %s at the router before import service discovery',
  async (kind) => {
    const file = structuredClone(history);
    const row = file.data.recovery.periodicHistory.executions[0]!;
    if (kind === 'periodicTaskId' || kind === 'workspaceId') {
      Object.assign(row, { [kind]: 'absent' });
    }
    if (kind === 'launchSnapshot') {
      Object.assign(row, { launchSnapshot: {} });
    }
    if (kind === 'undefined') {
      Object.assign(row, { startedAt: undefined });
    }
    if (kind === 'marker') {
      Object.assign(file.data.recovery.periodicHistory, {
        jsonStorage: [
          { model: 'PeriodicTaskExecution', identity: ['absent'], field: 'launchSnapshot' },
        ],
      });
    }
    const { caller } = createCaller({
      remoteAddress: '127.0.0.1',
      isLocal: true,
      origin: 'http://localhost:3000',
    });
    mockImportData.mockClear();
    await expect(Reflect.apply(caller.importData, caller, [file])).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(mockImportData).not.toHaveBeenCalled();
  }
);

describe('application update trust boundary', () => {
  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
    { remoteAddress: '127.0.0.1', isLocal: true, hasForwardedClientAddressHeaders: true },
  ])('rejects update mutations from untrusted clients: %j', async (trust) => {
    const { caller } = createCaller(trust);
    mockRequestUpdate.mockClear();
    mockCancelUpdate.mockClear();
    await expect(caller.requestUpdate({ version: '1.2.3' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(caller.cancelUpdate()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mockRequestUpdate).not.toHaveBeenCalled();
    expect(mockCancelUpdate).not.toHaveBeenCalled();
  });
  it('allows trusted local requests and public release checks', async () => {
    const { caller } = createCaller({ remoteAddress: '127.0.0.1', isLocal: true });
    mockRequestUpdate.mockResolvedValue({ phase: 'waiting', targetVersion: '1.2.3' });
    await expect(caller.requestUpdate({ version: '1.2.3' })).resolves.toEqual({
      phase: 'waiting',
      targetVersion: '1.2.3',
    });
    mockCancelUpdate.mockResolvedValue({ phase: 'idle' });
    await expect(caller.cancelUpdate()).resolves.toEqual({ phase: 'idle' });
    mockCheckUpdates.mockResolvedValue({ notices: [] });
    const { caller: remote } = createCaller({ remoteAddress: '203.0.113.10', isLocal: false });
    await expect(remote.checkUpdates()).resolves.toEqual({ notices: [] });
  });
});

describe('provider CLI upgrade trust boundary', () => {
  it.each([
    { remoteAddress: '203.0.113.10', isLocal: false },
    { remoteAddress: '127.0.0.1', isLocal: true, origin: 'https://untrusted.example' },
    { remoteAddress: '127.0.0.1', isLocal: true, hasForwardedClientAddressHeaders: true },
  ])('rejects upgrades from untrusted clients: %j', async (trust) => {
    const { caller, cliHealthService } = createCaller(trust);
    await expect(caller.upgradeProviderCLI({ provider: 'CLAUDE' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(cliHealthService.upgradeProviderCLI).not.toHaveBeenCalled();
  });

  it('reaches the CLI health service from a trusted local client', async () => {
    const { caller, cliHealthService } = createCaller({
      remoteAddress: '127.0.0.1',
      isLocal: true,
    });
    await expect(caller.upgradeProviderCLI({ provider: 'CODEX' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    });
    expect(cliHealthService.upgradeProviderCLI).toHaveBeenCalledWith('CODEX');
  });
});
