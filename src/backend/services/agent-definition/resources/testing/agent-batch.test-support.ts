import { createLedgerFixture } from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import type { IntegrationDatabase } from '@/backend/testing/integration-db';

export const base = Date.now();
export const at = (seconds: number) => new Date(base + seconds * 1000);
export const immediate = {
  version: 1 as const,
  channelIds: ['C1'],
  messageContains: 'bug',
  context: { includeThread: true, nearbyMessageCount: 5 },
};
export const settings = {
  type: 'SLACK_MESSAGE' as const,
  activationBoundary: {
    provider: 'SLACK',
    workspaceId: 'T1',
    appId: 'A1',
    channels: [{ channelId: 'C1', eventTs: '1.0' }],
  },
};

export async function createBatchFixture(
  db: IntegrationDatabase,
  runtime: typeof import('../../index')
) {
  const fixture = await createLedgerFixture(db, runtime);
  await db.prisma.agentConnection.update({
    where: { id: fixture.connectionId },
    data: { provider: 'SLACK', externalId: 'T1', appId: 'A1', credentialsEncrypted: 'bot' },
  });
  await db.prisma.agentTrigger.update({
    where: { id: fixture.triggerId },
    data: {
      ...settings,
      config: {
        ...immediate,
        collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 },
      },
    },
  });
  async function post(
    eventTs = '12.0',
    text = 'Bug',
    actorId = 'U1',
    threadTs: string | null = '10.0'
  ) {
    const result = await runtime.ingestEvent({
      connectionId: fixture.connectionId,
      providerEventId: crypto.randomUUID(),
      payload: {
        version: 1 as const,
        provider: 'SLACK',
        action: 'message',
        workspaceId: 'T1',
        appId: 'A1',
        channelId: 'C1',
        eventTs,
        threadTs,
        actorType: 'HUMAN',
        actorId,
        subtype: null,
        text,
        occurredAt: at(-30).toISOString(),
        observedAt: at(-20).toISOString(),
        sourceUrl: `https://slack.com/archives/C1/p${eventTs.replace('.', '')}`,
      },
    });
    return result.eventId;
  }

  return { ...fixture, post };
}
