/**
 * PR Detection Interceptor
 *
 * Monitors tool executions for `gh pr create` commands
 * and updates the workspace with the PR URL when detected.
 *
 * Branch discovery matches only the workspace branch, so this also attaches the
 * URL an agent's `gh pr create` or GitHub MCP PR creation prints. Claude sends
 * the command after announcing its tool call, so it reaches interceptors when
 * the call completes.
 */

import { githubCLIService, prSnapshotService } from '@/backend/services/github';
import { createLogger } from '@/backend/services/logger.service';
import { getGithubMcpCreatedPrUrl } from './github-mcp-pr-result';
import { resolvePRCreateRepository } from './pr-create-repository';
import {
  canCorroborateShellPRCreate,
  SHELL_PR_CORROBORATION_WINDOW_MS,
  type ShellPRCreateIntent,
  shellCreatedPrUrls,
  shellExactHeadPRView,
  shellPRCreateIntent,
} from './shell-pr-result';
import type { InterceptorContext, ToolEvent, ToolInterceptor } from './types';

const logger = createLogger('pr-detection');
const MAX_PENDING_CREATIONS = 100;

interface CreationAttempt {
  intent: ShellPRCreateIntent;
  toolUseId: string;
  context: InterceptorContext;
  startedAt: Date;
  launchContext: NonNullable<ToolEvent['prCreateLaunchContext']>;
}

interface RecoveryRun {
  controller: AbortController;
  attachments: Set<Promise<unknown>>;
  pendingCreates: Map<string, CreationAttempt>;
}

let recoveryRun: RecoveryRun | undefined;

export const prDetectionInterceptor: ToolInterceptor = {
  name: 'pr-detection',
  tools: '*',
  // A sub-agent's PR belongs to the workspace even when it pushed another branch.
  observesSubagents: true,

  start() {
    recoveryRun ??= {
      controller: new AbortController(),
      attachments: new Set(),
      pendingCreates: new Map(),
    };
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
    const run = recoveryRun;
    const childKey =
      event.toolName === 'Bash' && context.subagentId
        ? JSON.stringify([context.sessionId, context.subagentId])
        : null;
    const previous = run && childKey ? run.pendingCreates.get(childKey) : undefined;
    const mcpUrl = getGithubMcpCreatedPrUrl(event);
    const urls = mcpUrl ? [mcpUrl] : shellCreatedPrUrls(event);
    if (
      urls.length === 0 &&
      previous?.toolUseId === event.toolUseId &&
      previous?.launchContext === event.prCreateLaunchContext
    ) {
      return;
    }
    if (childKey) {
      run?.pendingCreates.delete(childKey);
    }
    const command = event.input.command ?? event.input.cmd;
    if (
      urls.length > 0 ||
      (typeof command === 'string' && command.includes('gh') && /\bpr\s+create\b/.test(command))
    ) {
      logger.debug('PR tool capture', {
        provider: context.provider,
        sessionId: context.sessionId.slice(0, 128).replace(/[^\w:-]/g, '_'),
        subagentId: context.subagentId?.slice(0, 128).replace(/[^\w:-]/g, '_'),
        toolCallId: event.toolUseId.slice(0, 128).replace(/[^\w:-]/g, '_'),
        outcome: urls.length > 0 ? 'direct_url' : 'missing_direct_url',
      });
    }
    for (const prUrl of urls) {
      await attachDetectedPR(context, prUrl);
    }
    if (urls.length === 0 && run && childKey) {
      await recoverCreatedPR(run, childKey, event, context, previous);
    }
  },
};

async function recoverCreatedPR(
  run: RecoveryRun,
  childKey: string,
  event: ToolEvent,
  context: InterceptorContext,
  previous: CreationAttempt | undefined
): Promise<void> {
  const { output, startedAt, prCreateLaunchContext } = event;
  if (!(startedAt && prCreateLaunchContext && output) || output.isError) {
    return;
  }
  if (previous && canCorroborate(previous, event, context, startedAt)) {
    const view = shellExactHeadPRView(event);
    if (view?.headBranch === previous.intent.headBranch) {
      await lookupCreatedPR(run, previous, view.url);
      return;
    }
  }
  const intent = shellPRCreateIntent(event, { allowImplicitRepository: true });
  if (!intent) {
    return;
  }
  const attempt = {
    intent,
    context,
    startedAt,
    launchContext: prCreateLaunchContext,
    toolUseId: event.toolUseId,
  };
  if (intent.repo || intent.directory) {
    await lookupCreatedPR(run, attempt);
    return;
  }
  if (!canCorroborateShellPRCreate(output, startedAt, context.timestamp)) {
    return;
  }
  run.pendingCreates.set(childKey, attempt);
  if (run.pendingCreates.size > MAX_PENDING_CREATIONS) {
    const oldest = run.pendingCreates.keys().next().value;
    if (oldest !== undefined) {
      run.pendingCreates.delete(oldest);
    }
  }
}

function canCorroborate(
  previous: CreationAttempt,
  event: ToolEvent,
  context: InterceptorContext,
  startedAt: Date
): boolean {
  const delay = startedAt.getTime() - previous.context.timestamp.getTime();
  return (
    // The adapter supplies one launch context object per native runtime.
    previous.launchContext === event.prCreateLaunchContext &&
    previous.toolUseId !== event.toolUseId &&
    previous.context.workspaceId === context.workspaceId &&
    previous.context.workingDir === context.workingDir &&
    delay >= 0 &&
    delay <= SHELL_PR_CORROBORATION_WINDOW_MS
  );
}

async function lookupCreatedPR(
  run: RecoveryRun,
  { intent, context, launchContext, startedAt }: CreationAttempt,
  corroboratingUrl?: string
): Promise<void> {
  const { signal } = run.controller;
  try {
    const repository = await resolvePRCreateRepository(
      corroboratingUrl ? { ...intent, directory: context.workingDir } : intent,
      context.workingDir,
      launchContext,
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
    if (!prUrl || (corroboratingUrl && corroboratingUrl !== prUrl) || signal.aborted) {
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
