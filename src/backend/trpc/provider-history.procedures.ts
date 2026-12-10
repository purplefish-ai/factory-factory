import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { NATIVE_DEFAULT_CODEX_ACCOUNT_ID } from '@/shared/codex-accounts';
import { WorkspaceStatus } from '@/shared/core';
import { SessionProvider } from '@prisma-gen/client';
import { startFreshAgentSession } from './session-start-rollback';
import { type Context, trustedLocalProcedure } from './trpc';

const providerHistoryInputSchema = z.object({
  workspaceId: z.string().min(1),
  provider: z.nativeEnum(SessionProvider),
  accountId: z.string().min(1).optional(),
  cursor: z.string().min(1).max(16_384).optional(),
});
const NATIVE_ACCOUNT_IDS = {
  CLAUDE: NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
  CODEX: NATIVE_DEFAULT_CODEX_ACCOUNT_ID,
};

const providerHistorySelectionSchema = providerHistoryInputSchema.extend({
  providerSessionId: z.string().min(1).max(256),
});

async function getProviderHistoryWorktree(ctx: Context, workspaceId: string) {
  const workspace = await ctx.appContext.services.workspaceDataService.findById(workspaceId);
  if (workspace?.status !== WorkspaceStatus.READY || !workspace.worktreePath) {
    throw new ApplicationError('PRECONDITION_FAILED', 'The workspace worktree is not ready');
  }
  return workspace.worktreePath;
}

async function listProviderHistory(
  ctx: Context,
  input: Omit<z.infer<typeof providerHistoryInputSchema>, 'workspaceId'>,
  cwd: string
) {
  try {
    return await ctx.appContext.services.sessionDataService.listProviderHistory({ ...input, cwd });
  } catch (error) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Could not read history from the selected provider account. Check sign-in and try again.',
      { cause: error }
    );
  }
}

async function previewProviderHistorySession(
  ctx: Context,
  { workspaceId, ...selection }: z.infer<typeof providerHistorySelectionSchema>
) {
  const services = ctx.appContext.services;
  return services.applicationUpdateAdmission.run(async () => {
    const cwd = await getProviderHistoryWorktree(ctx, workspaceId);
    const preview = await services.sessionDataService
      .readProviderHistoryPreview({ ...selection, cwd })
      .catch((error: unknown) => {
        throw new ApplicationError(
          'PRECONDITION_FAILED',
          'Could not preview this conversation. Try again or open the conversation.',
          { cause: error }
        );
      });
    if ((await getProviderHistoryWorktree(ctx, workspaceId)) !== cwd) {
      throw new ApplicationError('PRECONDITION_FAILED', 'The workspace worktree changed');
    }
    if (preview.outcome === 'missing') {
      throw new ApplicationError(
        'NOT_FOUND',
        'The conversation is unavailable in this worktree and account'
      );
    }
    return preview;
  });
}

// Coalesce duplicate opens while the first request owns startup and rollback.
const openingProviderHistory = new Map<string, Promise<{ id: string }>>();
async function openProviderHistorySession(
  ctx: Context,
  input: z.infer<typeof providerHistorySelectionSchema>
): Promise<{ id: string }> {
  const { workspaceId, providerSessionId, ...scope } = input;
  const provider = scope.provider;
  const accountId = scope.accountId ?? NATIVE_ACCOUNT_IDS[provider];
  const key = JSON.stringify([workspaceId, provider, accountId, providerSessionId]);
  const pending = openingProviderHistory.get(key);
  if (pending) {
    return pending;
  }
  const services = ctx.appContext.services;
  const operation = services.applicationUpdateAdmission.run(async () => {
    const cwd = await getProviderHistoryWorktree(ctx, workspaceId);
    const page = await listProviderHistory(ctx, scope, cwd);
    if (!page.supported) {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        'The selected provider cannot list conversations'
      );
    }
    const candidate = page.sessions.find((session) => session.sessionId === providerSessionId);
    if (!candidate) {
      throw new ApplicationError(
        'NOT_FOUND',
        'The conversation is unavailable in this worktree and account'
      );
    }
    const maxSessions = services.configService.getMaxSessionsPerWorkspace();
    const result = await services.sessionDataService.acquireProviderHistorySession({
      workspaceId,
      provider,
      accountId: scope.accountId,
      providerSessionId: candidate.sessionId,
      title: candidate.title,
      cwd,
      maxSessions,
    });
    if (result.outcome === 'workspace_unavailable') {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        'The workspace worktree changed. Refresh history and try again.'
      );
    }
    if (result.outcome === 'attachment_busy') {
      throw new ApplicationError(
        'CONFLICT',
        'This conversation is already opening in another Factory Factory process'
      );
    }
    if (result.outcome === 'limit_reached') {
      throw new ApplicationError(
        'PRECONDITION_FAILED',
        `Maximum sessions per workspace (${maxSessions}) reached`
      );
    }
    const id = result.session.id;
    if (result.outcome !== 'existing') {
      await startFreshAgentSession(
        ctx,
        id,
        () =>
          services.sessionLifecycleService.getOrCreateSessionClient(id, {
            attachProviderHistory: (assertCurrent) =>
              services.sessionDataService.completeProviderHistorySession(
                result.session,
                assertCurrent
              ),
            assertCurrent: async () => {
              if ((await getProviderHistoryWorktree(ctx, workspaceId)) !== cwd) {
                throw new ApplicationError('PRECONDITION_FAILED', 'The workspace worktree changed');
              }
            },
          }),
        () => services.sessionDataService.rollbackProviderHistorySession(id)
      );
    }
    return { id };
  });
  openingProviderHistory.set(key, operation);
  try {
    return await operation;
  } finally {
    openingProviderHistory.delete(key);
  }
}

export const providerHistoryProcedures = {
  listProviderHistory: trustedLocalProcedure
    .input(providerHistoryInputSchema)
    .query(({ ctx, input }) =>
      ctx.appContext.services.applicationUpdateAdmission.run(async () => {
        const { workspaceId, ...scope } = input;
        return listProviderHistory(ctx, scope, await getProviderHistoryWorktree(ctx, workspaceId));
      })
    ),

  previewProviderHistorySession: trustedLocalProcedure
    .input(providerHistorySelectionSchema)
    .query(({ ctx, input }) => previewProviderHistorySession(ctx, input)),

  openProviderHistorySession: trustedLocalProcedure
    .input(providerHistorySelectionSchema)
    .mutation(({ ctx, input }) => openProviderHistorySession(ctx, input)),
};
