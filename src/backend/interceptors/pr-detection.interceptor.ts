/**
 * PR Detection Interceptor
 *
 * Monitors tool executions for `gh pr create` commands
 * and updates the workspace with the PR URL when detected.
 */

import { githubCLIService, prSnapshotService } from '@/backend/services/github';
import { createLogger } from '@/backend/services/logger.service';
import { getGithubMcpCreatedPrUrl } from './github-mcp-pr-result';
import { resolvePRCreateRepository } from './pr-create-repository';
import { shellCreatedPrUrls, shellPRCreateIntent } from './shell-pr-result';
import type { InterceptorContext, ToolEvent, ToolInterceptor } from './types';

const logger = createLogger('pr-detection');

interface RecoveryRun {
  controller: AbortController;
  attachments: Set<Promise<unknown>>;
}

let recoveryRun: RecoveryRun | undefined;

export const prDetectionInterceptor: ToolInterceptor = {
  name: 'pr-detection',
  tools: '*',
  // A sub-agent's PR belongs to the workspace even when it pushed another branch.
  observesSubagents: true,

  start() {
    recoveryRun ??= { controller: new AbortController(), attachments: new Set() };
  },

  async stop() {
    const run = recoveryRun;
    recoveryRun = undefined;
    if (run) {
      run.controller.abort();
      await Promise.allSettled(run.attachments);
    }
  },

  async onToolComplete(event: ToolEvent, context: InterceptorContext): Promise<void> {
    const mcpUrl = getGithubMcpCreatedPrUrl(event);
    const urls = mcpUrl ? [mcpUrl] : shellCreatedPrUrls(event);
    for (const prUrl of urls) {
      await attachDetectedPR(context, prUrl);
    }
    if (urls.length === 0) {
      await recoverCreatedPR(event, context);
    }
  },
};

async function recoverCreatedPR(event: ToolEvent, context: InterceptorContext): Promise<void> {
  const run = recoveryRun;
  const { output, startedAt, prCreateLaunchContext } = event;
  if (
    !(run && context.subagentId && startedAt && prCreateLaunchContext && output) ||
    output.isError
  ) {
    return;
  }
  const intent = shellPRCreateIntent(event);
  if (!intent) {
    return;
  }

  const { signal } = run.controller;
  try {
    const repository = await resolvePRCreateRepository(
      intent,
      context.workingDir,
      prCreateLaunchContext,
      signal
    );
    if (!repository || signal.aborted) {
      return;
    }
    const prUrl = await githubCLIService.findRecentlyCreatedPR({
      repository,
      headBranch: intent.headBranch,
      baseBranch: intent.baseBranch,
      startedAt,
      completedAt: context.timestamp,
      signal,
    });
    if (!prUrl || signal.aborted) {
      return;
    }
    await attachDetectedPR(context, prUrl, run);
  } catch {
    if (!signal.aborted) {
      logger.debug('PR creation lookup did not complete', { workspaceId: context.workspaceId });
    }
  }
}

async function attachDetectedPR(
  context: InterceptorContext,
  prUrl: string,
  run?: RecoveryRun
): Promise<void> {
  const attachment = prSnapshotService.attachToolDiscoveredPRAndRefresh(
    context.workspaceId,
    context.workingDir,
    prUrl
  );
  run?.attachments.add(attachment);
  try {
    const result = await attachment;
    const details = { workspaceId: context.workspaceId, outcome: result.outcome };
    if (result.outcome === 'attached') {
      logger.info('Attached PR from creation command', {
        ...details,
        prId: result.prId,
        syncStatus: result.syncStatus,
      });
    } else if (result.outcome === 'workspace_unavailable') {
      logger.warn('Workspace unavailable for tool-discovered PR', details);
    } else {
      logger.debug('Tool-discovered PR association unchanged', details);
    }
  } catch (cause) {
    // Persistence errors can carry tool input. Record only recognizable codes.
    const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    logger.error('Failed to attach tool-discovered PR', {
      workspaceId: context.workspaceId,
      outcome: 'error',
      ...(typeof code === 'string' && /^(?:P\d{4}|E[A-Z]{2,20})$/.test(code)
        ? { errorCode: code }
        : {}),
    });
  } finally {
    run?.attachments.delete(attachment);
  }
}
