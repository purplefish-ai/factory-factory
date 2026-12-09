import { isAbsolute, normalize } from 'node:path';
import { z } from 'zod';
import { withAcpDiscoveryConnection } from './acp-discovery-connection';

const listCapability = z.object({
  loadSession: z.literal(true),
  sessionCapabilities: z.object({ list: z.record(z.string(), z.unknown()) }),
});
const listResponse = z.object({
  sessions: z.array(
    z.object({
      sessionId: z.string().min(1).max(256),
      cwd: z.string().refine(isAbsolute),
      title: z.string().nullish(),
      updatedAt: z.string().nullish(),
    })
  ),
  nextCursor: z.string().min(1).nullish(),
});

export function parseAcpProviderHistoryPage(response: unknown, cwd: string, cursor?: string) {
  const parsed = listResponse.parse(response);
  return {
    supported: true as const,
    sessions: parsed.sessions
      .filter((session) => normalize(session.cwd) === normalize(cwd))
      .map(({ sessionId, title, updatedAt }) => ({
        sessionId,
        title: title?.trim().slice(0, 256) || null,
        updatedAt: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? updatedAt : null,
      })),
    nextCursor: parsed.nextCursor !== cursor ? (parsed.nextCursor ?? null) : null,
  };
}

/** Query the selected account's history without opening a conversation. */
export function listAcpProviderHistory(
  input: Parameters<typeof withAcpDiscoveryConnection>[0] & { cursor?: string }
) {
  return withAcpDiscoveryConnection(input, async (connection, capabilities, run) => {
    if (!listCapability.safeParse(capabilities).success) {
      return { supported: false as const, sessions: [], nextCursor: null };
    }
    const page = await run(
      connection.extMethod('session/list', {
        cwd: input.cwd,
        ...(input.cursor ? { cursor: input.cursor } : {}),
      }),
      'history discovery list'
    );
    return parseAcpProviderHistoryPage(page, input.cwd, input.cursor);
  });
}
