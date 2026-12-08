/**
 * Tool-audit log router: the admin panel's window onto the `tool-audit` capsule.
 *
 * Reads and writes use `trustedLocalProcedure`. A change also requires a
 * browser `Origin`: the base check lets a local client with no `Origin` header
 * through (CLI tools, agent MCP servers), and an agent with a shell can send
 * such a request, so a plain `curl` must not be enough to turn the audit off.
 * A header is forgeable, so this raises the bar rather than closing the gap;
 * `TOOL_AUDIT_LOCKED` is the lock that does not depend on it. The router is
 * not exposed to agents through MCP or any other surface.
 */
import { TRPCError } from '@trpc/server';
import { toolAuditConfigInputSchema } from '@/shared/tool-audit';
import { router, trustedLocalProcedure } from './trpc';

const changeProcedure = trustedLocalProcedure.use(({ ctx, next }) => {
  if (ctx.requestTrust && !ctx.requestTrust.origin) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Audit log settings can only be changed from the Factory Factory app.',
    });
  }
  return next();
});

/** The capsule's own refusals (`ToolAuditError`), recognised by name: routers take services from the context. */
function toTRPCError(error: unknown): unknown {
  if (error instanceof Error && error.name === 'ToolAuditError') {
    const { code } = error as Error & { code?: string };
    return new TRPCError({
      code: code === 'LOCKED' ? 'FORBIDDEN' : 'BAD_REQUEST',
      message: error.message,
    });
  }
  return error;
}

export const toolAuditRouter = router({
  /** Saved settings, and whether this installation locks them. */
  getConfig: trustedLocalProcedure.query(async ({ ctx }) => {
    const service = ctx.appContext.services.toolAuditService;
    return { settings: await service.getSettings(), locked: service.isLocked() };
  }),

  /** Delivery status. Also read by the app-wide banner, so it does no work when off. */
  getStatus: trustedLocalProcedure.query(({ ctx }) =>
    ctx.appContext.services.toolAuditService.getStatus()
  ),

  updateConfig: changeProcedure
    .input(toolAuditConfigInputSchema)
    .mutation(async ({ ctx, input }) => {
      try {
        return await ctx.appContext.services.toolAuditService.updateSettings(input);
      } catch (error) {
        throw toTRPCError(error);
      }
    }),

  testConnection: changeProcedure.mutation(({ ctx }) =>
    ctx.appContext.services.toolAuditService.testConnection()
  ),
});
