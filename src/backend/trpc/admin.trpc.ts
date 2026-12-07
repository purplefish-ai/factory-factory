import { open } from 'node:fs/promises';
/**
 * Admin tRPC Router
 *
 * Provides admin operations for managing system health.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { factoryReleaseChecker, isNewerRelease } from '@/backend/lib/factory-update';
import { releaseVersionSchema } from '@/shared/application-updates';
import { exportDataSchema } from '@/shared/schemas/export-data.schema';
import type { DecisionLog } from '@prisma-gen/client';
import { buildAgentProcesses, mergeAgentSessions } from './admin-active-processes';
import { readFilteredLogEntriesPage } from './log-file-reader';
import { type Context, publicProcedure, router, trustedLocalProcedure } from './trpc';

const loggerName = 'admin-trpc';

const getLogger = (ctx: Context) => ctx.appContext.services.createLogger(loggerName);

const archivedBranchRemovalSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().min(1).max(1024),
  sha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
});

const archivedRefRemovalSchema = z.object({
  projectId: z.string().min(1),
  ref: z
    .string()
    .max(1024)
    .regex(/^refs\/factory-factory\/(?:archive|deleted-branches)\/[A-Za-z0-9/_-]+$/),
  sha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  tier: z.enum(['REDUNDANT', 'UNIQUE_WORK']),
});

export const adminRouter = router({
  checkUpdates: publicProcedure.query(({ ctx }) =>
    ctx.appContext.services.applicationUpdateService.checkUpdates()
  ),
  requestUpdate: trustedLocalProcedure
    .input(z.object({ version: releaseVersionSchema }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.applicationUpdateService.requestUpdate(input.version)
    ),
  cancelUpdate: trustedLocalProcedure.mutation(({ ctx }) =>
    ctx.appContext.services.applicationUpdateService.cancelUpdate()
  ),
  // Compatibility for clients loaded before the multi-component update prompt.
  checkFactoryUpdate: publicProcedure.query(async ({ ctx }) => {
    const { configService } = ctx.appContext.services;
    const currentVersion = configService.getAppVersion();
    const releaseCheck = configService.getReleaseCheckConfig();
    const latestVersion = releaseCheck.enabled
      ? await factoryReleaseChecker.getLatestVersion((error) => {
          getLogger(ctx).debug('Factory release check failed; backing off', {
            error: error instanceof Error ? error.message : String(error),
          });
        }, releaseCheck.registryUrl)
      : null;
    return {
      currentVersion,
      latestVersion,
      updateAvailable: latestVersion !== null && isNewerRelease(currentVersion, latestVersion),
    };
  }),

  /**
   * Get server information (port, environment, etc.)
   */
  getServerInfo: publicProcedure.query(({ ctx }) => {
    const { configService, serverInstanceService } = ctx.appContext.services;
    const backendPort = serverInstanceService.getPort();
    const config = configService.getSystemConfig();

    return {
      backendPort,
      environment: config.nodeEnv,
      version: configService.getAppVersion(),
    };
  }),

  /**
   * Get system statistics
   */
  getSystemStats: publicProcedure.query(({ ctx }) => {
    const { configService, rateLimiter } = ctx.appContext.services;
    const apiUsage = rateLimiter.getApiUsageStats();
    const config = configService.getSystemConfig();

    return {
      apiUsage,
      environment: config.nodeEnv,
    };
  }),

  /**
   * Recent whole-machine CPU and memory load, oldest first, for the header
   * sparkline. A poll passes the time of its newest sample as `after` and gets
   * only what is new, unless that sample has left the window.
   */
  getHostMetrics: publicProcedure
    .input(z.object({ after: z.number().int().nonnegative() }).optional())
    .query(({ ctx, input }) =>
      ctx.appContext.services.hostMetricsService.getHistoryAfter(input?.after)
    ),

  /** What is using the machine: the heaviest workspaces, apps and processes. */
  getHostLoadBreakdown: publicProcedure.query(({ ctx }) =>
    ctx.appContext.services.getHostLoadBreakdown()
  ),

  /**
   * Export decision logs to JSON
   */
  exportDecisionLogs: publicProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        since: z.string().optional(), // ISO date string
        limit: z.number().default(1000),
      })
    )
    .query(async ({ ctx, input }) => {
      const { decisionLogQueryService } = ctx.appContext.services;
      const logs = await decisionLogQueryService.list({
        agentId: input.agentId,
        limit: input.limit,
      });

      // Filter by date if provided
      const sinceDate = input.since ? new Date(input.since) : null;
      const filteredLogs: DecisionLog[] = sinceDate
        ? logs.filter((log: DecisionLog) => new Date(log.timestamp) >= sinceDate)
        : logs;

      return {
        count: filteredLogs.length,
        logs: filteredLogs.map((log: DecisionLog) => ({
          id: log.id,
          agentId: log.agentId,
          decision: log.decision,
          reasoning: log.reasoning,
          context: log.context,
          timestamp: log.timestamp.toISOString(),
        })),
      };
    }),

  /**
   * Update rate limiter configuration
   */
  updateRateLimits: publicProcedure
    .input(
      z.object({
        claudeRequestsPerMinute: z.number().optional(),
        claudeRequestsPerHour: z.number().optional(),
      })
    )
    .mutation(({ ctx, input }) => {
      const { rateLimiter } = ctx.appContext.services;
      const logger = getLogger(ctx);

      logger.info('Updating rate limits', input);

      rateLimiter.updateConfig(input);

      return {
        success: true,
        newConfig: rateLimiter.getConfig(),
      };
    }),

  /**
   * Get API usage by agent
   */
  getApiUsageByAgent: publicProcedure.query(({ ctx }) => {
    const { rateLimiter } = ctx.appContext.services;
    const usageByAgent = rateLimiter.getUsageByAgent();
    const usageByTopLevelTask = rateLimiter.getUsageByTopLevelTask();

    return {
      byAgent: Object.fromEntries(usageByAgent),
      byTopLevelTask: Object.fromEntries(usageByTopLevelTask),
    };
  }),

  /**
   * Reset API usage statistics
   */
  resetApiUsageStats: publicProcedure.mutation(({ ctx }) => {
    const { rateLimiter } = ctx.appContext.services;
    rateLimiter.resetUsageStats();
    return { success: true, message: 'API usage statistics reset' };
  }),

  /**
   * Check CLI dependencies health (Claude CLI, GitHub CLI).
   * Returns status of each CLI and whether all are healthy.
   */
  checkCLIHealth: publicProcedure
    .input(z.object({ forceRefresh: z.boolean().default(false) }).optional())
    .query(({ ctx, input }) => {
      const { cliHealthService } = ctx.appContext.services;
      return cliHealthService.checkHealth(input?.forceRefresh ?? false);
    }),

  /**
   * Reject legacy global upgrades; provider runtimes are managed with the app.
   */
  upgradeProviderCLI: trustedLocalProcedure
    .input(z.object({ provider: z.enum(['CLAUDE', 'CODEX']) }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.appContext.services.cliHealthService.upgradeProviderCLI(input.provider);
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }),

  /**
   * Get all active processes (Agent sessions via ACP and Terminal)
   */
  getActiveProcesses: publicProcedure.query(async ({ ctx }) => {
    const {
      acpRuntimeManager,
      sessionDataService,
      terminalService,
      terminalSessionService,
      workspaceDataService,
    } = ctx.appContext.services;
    const logger = getLogger(ctx);
    // Get active ACP sessions from in-memory map
    const activeAcpProcesses = acpRuntimeManager.getAllActiveProcesses();

    // Resolve active ACP sessions by sessionId (not by providerProcessPid).
    const activeSessionIds = activeAcpProcesses.map((process) => process.sessionId);
    const activeDbSessions = await sessionDataService.findAgentSessionsByIds(activeSessionIds);

    // Get active terminals from in-memory map, with usage sampled for this view.
    await terminalService.refreshResourceUsage();
    const activeTerminals = terminalService.getAllTerminals();

    // Include PID-backed DB sessions not in memory (orphan/stale edge cases).
    const agentSessionsWithPid = await sessionDataService.findAgentSessionsWithPid();
    const mergedAgentSessions = mergeAgentSessions(activeDbSessions, agentSessionsWithPid);

    // Get terminal sessions with PIDs from database
    const terminalSessionsWithPid = await terminalSessionService.listPidBackedSessions();

    // The session limit counts sessions with or without a process, so read it from the database.
    const busiestSlots = await sessionDataService.findBusiestWorkspaceSessionSlots();

    // Get workspace info for all related workspaces (with project for URL generation)
    const workspaceIds = new Set([
      ...mergedAgentSessions.map((s) => s.workspaceId),
      ...terminalSessionsWithPid.map((s) => s.workspaceId),
      ...activeTerminals.map((t) => t.workspaceId),
      ...(busiestSlots ? [busiestSlots.workspaceId] : []),
    ]);
    const workspaces = await workspaceDataService.findByIdsWithProject(Array.from(workspaceIds));
    const workspaceMap = new Map(workspaces.map((w) => [w.id, w]));

    const { agentProcesses, orphanedSessionIds } = buildAgentProcesses({
      activeAcpProcesses,
      dbSessions: mergedAgentSessions,
      workspaceById: workspaceMap,
    });
    for (const sessionId of orphanedSessionIds) {
      const memProcess = activeAcpProcesses.find((process) => process.sessionId === sessionId);
      logger.warn('Found in-memory ACP process without DB record', {
        sessionId,
        pid: memProcess?.pid,
        status: memProcess?.status,
      });
    }

    // Build enriched terminal process list
    const terminalProcesses = activeTerminals.map((terminal) => {
      const dbSession = terminalSessionsWithPid.find(
        (s) => s.workspaceId === terminal.workspaceId && s.pid === terminal.pid
      );
      const workspace = workspaceMap.get(terminal.workspaceId);
      return {
        terminalId: terminal.id,
        workspaceId: terminal.workspaceId,
        workspaceName: workspace?.name ?? 'Unknown',
        workspaceBranch: workspace?.branchName ?? null,
        projectSlug: workspace?.project.slug ?? null,
        pid: terminal.pid,
        cols: terminal.cols,
        rows: terminal.rows,
        createdAt: terminal.createdAt,
        dbSessionId: dbSession?.id ?? null,
        // Resource monitoring data
        cpuPercent: terminal.resourceUsage?.cpu ?? null,
        memoryBytes: terminal.resourceUsage?.memory ?? null,
      };
    });

    const busiestWorkspace = busiestSlots && workspaceMap.get(busiestSlots.workspaceId);

    return {
      agent: agentProcesses,
      terminal: terminalProcesses,
      summary: {
        totalAgent: agentProcesses.length,
        totalTerminal: terminalProcesses.length,
        total: agentProcesses.length + terminalProcesses.length,
        busiestWorkspace: busiestSlots
          ? {
              workspaceId: busiestSlots.workspaceId,
              workspaceName: busiestWorkspace?.name ?? 'Unknown',
              projectSlug: busiestWorkspace?.project.slug ?? null,
              sessionCount: busiestSlots.slotCount,
            }
          : null,
      },
    };
  }),

  /**
   * Manually trigger ratchet check for all workspaces with PRs.
   * Useful for testing ratchet functionality.
   */
  triggerRatchetCheck: publicProcedure.mutation(async ({ ctx }) => {
    const { ratchetService } = ctx.appContext.services;
    const logger = getLogger(ctx);

    logger.info('Manually triggering ratchet check for all workspaces');
    const result = await ratchetService.checkAllWorkspaces();
    return {
      success: true,
      checked: result.checked,
      stateChanges: result.stateChanges,
      actionsTriggered: result.actionsTriggered,
    };
  }),

  /**
   * Export all data for backup/migration.
   * Exports projects, workspaces, sessions, and user preferences.
   * Excludes cached data (workspaceOrder, cachedSlashCommands) which will rebuild.
   */
  exportData: publicProcedure.query(({ ctx }) => {
    const { configService, dataBackupService } = ctx.appContext.services;
    return dataBackupService.exportData(configService.getAppVersion());
  }),

  /**
   * Import data from a backup file.
   * Skips records that already exist (by ID).
   * Returns counts of imported/skipped records.
   */
  importData: trustedLocalProcedure.input(exportDataSchema).mutation(async ({ ctx, input }) => {
    const results = await ctx.appContext.services.dataBackupService.importData(input);
    return {
      success: true,
      results,
    };
  }),

  /**
   * List worktree directories not owned by any non-archived workspace.
   */
  listOrphanedWorktrees: publicProcedure.query(({ ctx }) =>
    ctx.appContext.services.orphanedWorktreeService.findOrphanedWorktrees()
  ),

  /**
   * Remove orphaned worktree directories. Orphans are re-detected server-side.
   */
  removeOrphanedWorktrees: trustedLocalProcedure.mutation(({ ctx }) =>
    ctx.appContext.services.orphanedWorktreeService.removeOrphanedWorktrees()
  ),

  /**
   * List local branches only archived workspaces used whose commits are safe
   * on a remote or in a merged pull request.
   */
  listArchivedBranchCandidates: publicProcedure.query(({ ctx }) =>
    ctx.appContext.services.archivedBranchCleanupService.findCandidates()
  ),

  /**
   * Delete listed archived-workspace branches. Candidates are re-detected
   * server-side; a branch that moved since it was listed is skipped.
   */
  removeArchivedBranches: trustedLocalProcedure
    .input(z.object({ branches: z.array(archivedBranchRemovalSchema).min(1).max(10_000) }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.archivedBranchCleanupService.removeBranches(input.branches)
    ),

  /**
   * List archive refs and deleted-branch pins that can be deleted, in two
   * tiers: redundant, and holding work found nowhere else (only once old).
   */
  listArchivedRefCandidates: publicProcedure.query(({ ctx }) =>
    ctx.appContext.services.archivedRefCleanupService.findCandidates()
  ),

  /**
   * Delete listed archive refs and pins. Candidates are re-detected
   * server-side; a ref that moved, or that now holds work found nowhere else
   * when it was listed as redundant, is skipped.
   */
  removeArchivedRefs: trustedLocalProcedure
    .input(z.object({ refs: z.array(archivedRefRemovalSchema).min(1).max(10_000) }))
    .mutation(({ ctx, input }) =>
      ctx.appContext.services.archivedRefCleanupService.removeRefs(input.refs)
    ),

  /**
   * Get parsed log entries from server.log with filtering and pagination.
   */
  getLogs: publicProcedure
    .input(
      z.object({
        search: z.string().optional(),
        level: z.enum(['error', 'warn', 'info', 'debug']).optional(),
        since: z.string().optional(), // ISO date string
        until: z.string().optional(), // ISO date string
        limit: z.number().min(1).max(1000).default(200),
        offset: z.number().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      const filePath = ctx.appContext.services.getLogFilePath();

      const filter = {
        level: input.level,
        search: input.search?.toLowerCase(),
        sinceMs: input.since ? new Date(input.since).getTime() : null,
        untilMs: input.until ? new Date(input.until).getTime() : null,
      };

      try {
        const page = await readFilteredLogEntriesPage(filePath, filter, {
          limit: input.limit,
          offset: input.offset,
        });
        return { ...page, filePath };
      } catch {
        return {
          entries: [],
          total: 0,
          totalIsExact: false,
          hasMore: false,
          filePath,
        };
      }
    }),

  /**
   * Download the raw log file content.
   */
  downloadLogFile: publicProcedure.query(async ({ ctx }) => {
    const filePath = ctx.appContext.services.getLogFilePath();
    const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
    try {
      const fh = await open(filePath, 'r');
      try {
        const fileStats = await fh.stat();
        const startByte = Math.max(0, fileStats.size - MAX_DOWNLOAD_BYTES);
        const buf = Buffer.alloc(fileStats.size - startByte);
        await fh.read(buf, 0, buf.length, startByte);
        let content = buf.toString('utf-8');
        // If we skipped the beginning, trim to the first complete line
        if (startByte > 0) {
          const firstNewline = content.indexOf('\n');
          if (firstNewline !== -1) {
            content = content.slice(firstNewline + 1);
          }
        }
        return content;
      } finally {
        await fh.close();
      }
    } catch {
      return '';
    }
  }),

  /**
   * Stop a session by ID (admin override).
   * This allows admins to forcefully stop sessions that may be stuck or consuming resources.
   */
  stopSession: publicProcedure
    .input(z.object({ sessionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { acpRuntimeManager, sessionLifecycleService } = ctx.appContext.services;
      const logger = getLogger(ctx);

      const wasRunning = acpRuntimeManager.isSessionRunning(input.sessionId);

      logger.info('Admin stopping session', {
        sessionId: input.sessionId,
        wasRunning,
      });

      await sessionLifecycleService.stopSession(input.sessionId);

      return {
        wasRunning,
      };
    }),
});
