import { z } from 'zod';
import { prisma } from '@/backend/db';
import { ledgerTransaction } from '@/backend/services/agent-definition/resources/agent-ledger-transaction';
import { slackConnectionSummarySchema } from '@/shared/slack-connection';
import { Prisma } from '@prisma-gen/client';
import { retainRegisteredSlackThreads } from './slack-followup.accessor';

const sqliteBoolean = z
  .union([z.boolean(), z.literal(0), z.literal(1), z.literal(0n), z.literal(1n)])
  .transform(Boolean);
const summariesSchema = z.array(
  slackConnectionSummarySchema.extend({
    isEnabled: sqliteBoolean,
    hasCredentials: sqliteBoolean,
    hasAppToken: sqliteBoolean,
  })
);

// Compute credential presence in SQLite so summary reads never load ciphertext.
async function summaries(id?: string) {
  const rows = await prisma.$queryRaw<unknown>`
    SELECT "id", "name", "externalId" AS "workspaceId", "isEnabled",
      ("credentialsEncrypted" IS NOT NULL AND "credentialsEncrypted" <> '') AS "hasCredentials",
      ("appCredentialsEncrypted" IS NOT NULL AND "appCredentialsEncrypted" <> '') AS "hasAppToken",
      "appId"
    FROM "AgentConnection"
    WHERE "provider" = 'SLACK' ${id === undefined ? Prisma.empty : Prisma.sql`AND "id" = ${id}`}
    ORDER BY "createdAt" ASC
  `;
  return summariesSchema.parse(rows);
}
async function summary(id: string) {
  return (await summaries(id))[0] ?? null;
}

async function retainConnectionThreads(tx: Prisma.TransactionClient, id: string) {
  const triggers = await tx.agentTrigger.findMany({
    where: { connectionId: id, type: 'SLACK_REACTION' },
    select: { id: true },
  });
  await retainRegisteredSlackThreads(
    tx,
    triggers.map((trigger) => trigger.id)
  );
}

export const slackConnectionAccessor = {
  list() {
    return summaries();
  },
  summary,
  get(id: string) {
    return prisma.agentConnection.findFirst({ where: { id, provider: 'SLACK' } });
  },
  async appIdForWorkspace(workspaceId: string) {
    const connection = await prisma.agentConnection.findUnique({
      where: { provider_externalId: { provider: 'SLACK', externalId: workspaceId } },
      select: { appId: true },
    });
    return connection?.appId ?? null;
  },
  /**
   * Saves a bot token. A saved app-level token survives only when it belongs to
   * `keepAppId`, the replacement bot's own app; otherwise it is cleared.
   */
  async save(
    workspaceId: string,
    name: string,
    credentialsEncrypted: string,
    keepAppId: string | null
  ) {
    const connection = await ledgerTransaction(async (tx) => {
      const previous = await tx.agentConnection.findUnique({
        where: { provider_externalId: { provider: 'SLACK', externalId: workspaceId } },
        select: { id: true, appId: true },
      });
      if (previous?.appId && previous.appId !== keepAppId) {
        await retainConnectionThreads(tx, previous.id);
      }
      const saved = await tx.agentConnection.upsert({
        where: { provider_externalId: { provider: 'SLACK', externalId: workspaceId } },
        create: { provider: 'SLACK', externalId: workspaceId, name, credentialsEncrypted },
        update: {
          name,
          credentialsEncrypted,
          isEnabled: true,
          slackFollowupRevision: { increment: 1 },
        },
        select: { id: true },
      });
      await tx.agentConnection.updateMany({
        where: {
          id: saved.id,
          ...(keepAppId ? { OR: [{ appId: null }, { appId: { not: keepAppId } }] } : {}),
        },
        data: { appCredentialsEncrypted: null, appId: null },
      });
      return saved;
    });
    const saved = await summary(connection.id);
    if (!saved) {
      throw new Error('Saved Slack connection is missing');
    }
    return saved;
  },
  /**
   * Stores the app-level token only if the bot credential it was validated
   * against is still the saved, enabled one.
   */
  async saveAppCredentials(input: {
    id: string;
    validatedBotCredentials: string;
    validatedFollowupRevision: number;
    appCredentialsEncrypted: string;
    appId: string;
  }) {
    const result = await prisma.agentConnection.updateMany({
      where: {
        id: input.id,
        provider: 'SLACK',
        isEnabled: true,
        credentialsEncrypted: input.validatedBotCredentials,
        slackFollowupRevision: input.validatedFollowupRevision,
      },
      data: {
        appCredentialsEncrypted: input.appCredentialsEncrypted,
        appId: input.appId,
        slackFollowupRevision: { increment: 1 },
      },
    });
    return result.count ? summary(input.id) : null;
  },
  async clearAppCredentials(id: string) {
    const result = await ledgerTransaction(async (tx) => {
      await retainConnectionThreads(tx, id);
      return tx.agentConnection.updateMany({
        where: { id, provider: 'SLACK' },
        data: {
          appCredentialsEncrypted: null,
          appId: null,
          slackFollowupRevision: { increment: 1 },
        },
      });
    });
    return result.count ? summary(id) : null;
  },
  disconnect(id: string) {
    return ledgerTransaction(async (tx) => {
      await retainConnectionThreads(tx, id);
      return tx.agentConnection.updateMany({
        where: { id, provider: 'SLACK' },
        data: {
          credentialsEncrypted: null,
          appCredentialsEncrypted: null,
          appId: null,
          isEnabled: false,
          slackFollowupRevision: { increment: 1 },
        },
      });
    });
  },
};
