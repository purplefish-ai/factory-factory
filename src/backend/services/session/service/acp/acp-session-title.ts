import { z } from 'zod';
import type { AcpConnection } from './acp-connection';
import { withAcpDiscoveryConnection } from './acp-discovery-connection';
import { toAcpSessionId } from './acp-session-identity';
import type { AcpProvider } from './types';

const titleCapability = z.object({
  sessionCapabilities: z.object({ title: z.object({}) }),
});
const titleResponse = z.object({ title: z.string().min(1) });

export function supportsAcpSessionTitle(capabilities: Record<string, unknown>): boolean {
  return titleCapability.safeParse(capabilities).success;
}

export async function setAcpSessionTitle(
  connection: Pick<AcpConnection, 'setSessionTitle'>,
  provider: AcpProvider,
  providerSessionId: string,
  title: string
): Promise<void> {
  titleResponse.parse(
    await connection.setSessionTitle({
      sessionId: toAcpSessionId(provider, providerSessionId),
      title,
    })
  );
}

export async function setInactiveAcpSessionTitle(
  input: Parameters<typeof withAcpDiscoveryConnection>[0] & {
    providerSessionId: string;
    title: string;
    assertCurrent(): Promise<void>;
    assertOwnership(): void;
  }
): Promise<'synced' | 'unsupported'> {
  return withAcpDiscoveryConnection(input, async (connection, capabilities, run) => {
    await input.assertCurrent();
    if (!supportsAcpSessionTitle(capabilities)) {
      return 'unsupported';
    }
    input.assertOwnership();
    await run(
      setAcpSessionTitle(connection, input.provider, input.providerSessionId, input.title),
      'session title update'
    );
    return 'synced';
  });
}
