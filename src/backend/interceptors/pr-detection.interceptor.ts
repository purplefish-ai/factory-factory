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
      await attachDetectedPR(event, context, prUrl);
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
    await attachRecoveredPR(run, context, prUrl);
  } catch {
    if (!signal.aborted) {
      logger.debug('PR creation lookup did not complete', { workspaceId: context.workspaceId });
    }
  }
}

async function attachRecoveredPR(
  run: RecoveryRun,
  context: InterceptorContext,
  prUrl: string
): Promise<void> {
  const attachment = prSnapshotService.attachToolDiscoveredPRAndRefresh(
    context.workspaceId,
    context.workingDir,
    prUrl
  );
  run.attachments.add(attachment);
  try {
    const result = await attachment;
    if (result.success) {
      logger.info('Recovered PR from creation command', { workspaceId: context.workspaceId });
    }
  } finally {
    run.attachments.delete(attachment);
  }
}

async function attachDetectedPR(event: ToolEvent, context: InterceptorContext, prUrl: string) {
  if (event.output?.isError) {
    logger.info('Detected PR URL in error output of gh pr create — PR may already exist', {
      workspaceId: context.workspaceId,
      prUrl,
    });
  }

  logger.info('Detected PR creation', {
    workspaceId: context.workspaceId,
    prUrl,
  });

  // Route through PRSnapshotService for canonical PR attachment
  const result = await prSnapshotService.attachAndRefreshPR(context.workspaceId, prUrl);

  if (!result.success) {
    if (result.reason === 'fetch_failed') {
      logger.warn('Attached PR URL but could not fetch snapshot details', {
        workspaceId: context.workspaceId,
        prUrl,
      });
    } else {
      logger.warn('Failed to attach PR and refresh snapshot', {
        workspaceId: context.workspaceId,
        prUrl,
        reason: result.reason,
      });
    }
    return;
  }

  logger.info('Attached PR and updated workspace snapshot', {
    workspaceId: context.workspaceId,
    prUrl,
    prNumber: result.snapshot.prNumber,
    prState: result.snapshot.prState,
  });
}
