import { z } from 'zod';
import { createLogger } from '@/backend/services/logger.service';
import type { AcpConnection } from './acp-connection';
import { withTimeout } from './acp-runtime-spawn';

const logger = createLogger('acp-claude-account');
const rpcFailure = z.object({ code: z.number().optional() });

const authStatus = z.object({
  state: z.literal('authenticated'),
  accounts: z.array(
    z.object({
      active: z.boolean().optional(),
      email: z.string().trim().min(1).optional(),
      _meta: z.object({ claudeCode: z.object({ kind: z.string() }) }),
    })
  ),
});

/** Check the session's effective provider after the adapter applies workspace settings. */
export async function verifyClaudeSessionAccount(
  connection: AcpConnection,
  expectedEmail: string | null | undefined
): Promise<void> {
  const timeoutError = new Error('Claude profile verification timed out.');
  const response = await withTimeout({
    promise: connection.extMethod('auth/status', {}),
    timeoutMs: 6000,
    description: 'Claude profile verification',
    timeoutError,
  }).catch((error: unknown) => {
    const details = rpcFailure.safeParse(error);
    logger.warn('Claude adapter authentication status request failed', {
      reason: error === timeoutError ? 'timeout' : 'rpc_failure',
      code: details.success ? details.data.code : undefined,
    });
    return undefined;
  });
  const status = authStatus.safeParse(response);
  const account = status.success ? status.data.accounts.find((entry) => entry.active) : undefined;
  if (
    account?._meta.claudeCode.kind !== 'account' ||
    !expectedEmail?.trim() ||
    !account.email ||
    account.email.toLowerCase() !== expectedEmail.trim().toLowerCase()
  ) {
    throw new Error('Claude Code could not verify the selected profile for this workspace.');
  }
}
