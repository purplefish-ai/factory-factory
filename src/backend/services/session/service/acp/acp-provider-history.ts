import { isAbsolute, normalize } from 'node:path';
import { z } from 'zod';
import type { SessionNotification } from '@/shared/acp-protocol/sdk-types';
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

type DiscoveryOperation = Parameters<typeof withAcpDiscoveryConnection>[1];
type HistoryScope = Parameters<typeof withAcpDiscoveryConnection>[0] & { cursor?: string };

async function readHistoryPage(
  { cwd, cursor }: HistoryScope,
  ...[connection, capabilities, run]: Parameters<DiscoveryOperation>
) {
  if (!listCapability.safeParse(capabilities).success) {
    return { supported: false as const, sessions: [], nextCursor: null };
  }
  const page = await run(
    connection.extMethod('session/list', { cwd, ...(cursor ? { cursor } : {}) }),
    'history discovery list'
  );
  return parseAcpProviderHistoryPage(page, cwd, cursor);
}

/** Query the selected account's history without opening a conversation. */
export function listAcpProviderHistory(input: HistoryScope) {
  return withAcpDiscoveryConnection(input, (...connection) =>
    readHistoryPage(input, ...connection)
  );
}

const sessionReadCapability = z.object({
  sessionRead: z.object({ supported: z.literal(true) }),
});
const sessionReadResult = z.object({ cursorId: z.string().optional() });
const previewUpdate = z.object({
  sessionUpdate: z.enum(['user_message_chunk', 'agent_message_chunk']),
  messageId: z.string().max(256).nullish(),
  content: z.object({ type: z.literal('text'), text: z.string().min(1) }),
});

const MAX_PREVIEW_UPDATES = 100;
const MAX_PREVIEW_CHUNK_LENGTH = 16_000;
const MAX_PREVIEW_TEXT_LENGTH = 128_000;

/** Preview the selected conversation without taking ownership of it. */
export function readAcpProviderHistoryPreview(input: HistoryScope & { providerSessionId: string }) {
  const updates: z.infer<typeof previewUpdate>[] = [];
  let collecting = false;
  let truncated = false;
  let length = 0;
  const collectUpdate = ({ sessionId, update }: SessionNotification) => {
    if (!collecting || sessionId !== input.providerSessionId) {
      return;
    }
    const textUpdate = previewUpdate.safeParse(update).data;
    if (!textUpdate) {
      return;
    }
    const { text } = textUpdate.content;
    if (text.length > MAX_PREVIEW_CHUNK_LENGTH) {
      textUpdate.content.text = `${text.slice(0, MAX_PREVIEW_CHUNK_LENGTH - 1).toWellFormed()}…`;
      truncated = true;
    }
    length += textUpdate.content.text.length;
    updates.push(textUpdate);
    while (updates.length > MAX_PREVIEW_UPDATES || length > MAX_PREVIEW_TEXT_LENGTH) {
      length -= updates.shift()?.content.text.length ?? 0;
      truncated = true;
    }
  };
  return withAcpDiscoveryConnection(
    {
      ...input,
      sessionUpdate: (params) => {
        collectUpdate(params);
        return Promise.resolve();
      },
    },
    async (...discovery) => {
      const [connection, , run, metadata] = discovery;
      if (!sessionReadCapability.safeParse(metadata).success) {
        return { outcome: 'unsupported' as const };
      }
      const page = await readHistoryPage(input, ...discovery);
      if (!page.supported) {
        return { outcome: 'unsupported' as const };
      }
      if (!page.sessions.some((session) => session.sessionId === input.providerSessionId)) {
        return { outcome: 'missing' as const };
      }
      collecting = true;
      try {
        const result = await run(
          connection.extMethod('_session/read', {
            sessionId: input.providerSessionId,
            cwd: input.cwd,
          }),
          'history transcript preview'
        );
        sessionReadResult.parse(result);
      } finally {
        collecting = false;
      }
      const profile = input.claudeAccountContext;
      if (profile && profile.accountId !== null) {
        await run(profile.recheckIdentity(), 'history preview account recheck');
      }
      return { outcome: 'ready' as const, updates, truncated };
    }
  );
}
