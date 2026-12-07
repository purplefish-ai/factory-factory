import { z } from 'zod';
import type { AcpConnection } from './acp-connection';
import { withTimeout } from './acp-runtime-spawn';

const authStatus = z.object({
  state: z.literal('authenticated'),
  accounts: z.array(
    z.object({
      active: z.boolean().optional(),
      email: z.string().optional(),
      _meta: z.object({ claudeCode: z.object({ kind: z.string() }) }),
    })
  ),
});

/** Check the session's effective provider after the adapter applies workspace settings. */
export async function verifyClaudeSessionAccount(
  connection: AcpConnection,
  expectedEmail: string | null | undefined
): Promise<void> {
  const response = await withTimeout({
    promise: connection.extMethod('auth/status', {}),
    timeoutMs: 6000,
    description: 'Claude profile verification',
  }).catch(() => undefined);
  const status = authStatus.safeParse(response);
  const account = status.success ? status.data.accounts.find((entry) => entry.active) : undefined;
  if (
    account?._meta.claudeCode.kind !== 'account' ||
    (expectedEmail && account.email && account.email.toLowerCase() !== expectedEmail.toLowerCase())
  ) {
    throw new Error('Claude Code could not verify the selected profile for this workspace.');
  }
}
