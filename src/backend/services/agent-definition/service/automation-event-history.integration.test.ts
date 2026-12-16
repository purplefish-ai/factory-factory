import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  candidateQuery,
  type EventPosition,
} from '@/backend/services/agent-definition/resources/automation-event-history.accessor';
import { createLedgerFixture } from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { Prisma } from '@prisma-gen/client';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual('../index');
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

it('filters by repository, rebuilds links and shares run attribution with automation history', async () => {
  const service = new runtime.AgentManagementService();
  const github = await createLedgerFixture(db, runtime);
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: github.definitionId },
  });
  const eventId = await github.event();
  await github.admit(eventId);
  const run = await db.prisma.agentRun.findFirstOrThrow({ where: { eventId } });
  await db.prisma.agentEvent.update({
    where: { id: eventId },
    data: { payload: { ...github.github().payload, sourceUrl: 'javascript:alert(1)' } },
  });
  const page = await service.listEvents({ projectId, repositoryId: 'repo-1' });
  expect(page.items).toMatchObject([
    {
      id: eventId,
      provider: 'GITHUB',
      scopeId: 'repo-1',
      sourceUrl: 'https://github.com/org/repo/issues/1',
    },
  ]);
  expect((await service.listEvents({ projectId, repositoryId: 'repo-2' })).items).toEqual([]);
  expect((await service.eventDetail({ projectId, eventId })).decisions).toMatchObject([
    { agentName: 'Investigator', evaluation: { runRelation: 'ASSOCIATED', runId: run.id } },
  ]);
  await db.prisma
    .$executeRaw`UPDATE AgentEvaluation SET configurationSnapshot = json_set(configurationSnapshot, '$.trigger.config.repositoryIds[0]', 'repo-2') WHERE eventId = ${eventId}`;
  expect((await service.listEvents({ projectId })).items).toEqual([]);
  await expect(service.eventDetail({ projectId, eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('pages a large project in key order without sorting its evaluation history', async () => {
  const github = await createLedgerFixture(db, runtime);
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: github.definitionId },
  });
  const eventId = await github.event();
  await github.evaluation(eventId);
  const other = await db.prisma.project.create({
    data: {
      name: 'Second',
      slug: 'second',
      repoPath: '/second',
      worktreeBasePath: '/second-wt',
      agentDefinitions: { create: { name: 'Another', instructions: 'Help' } },
    },
  });
  await db.prisma.$executeRaw`
    WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n < 5000)
    INSERT INTO AgentEvent(id, connectionId, providerEventId, payload, occurredAt, observedAt, payloadExpiresAt, identityExpiresAt)
    SELECT printf('bulk-%05d',n), connectionId, 'bulk-'||n, payload, occurredAt, observedAt, payloadExpiresAt, identityExpiresAt
    FROM series, AgentEvent WHERE id = ${eventId}`;
  await db.prisma.$executeRaw`
    INSERT INTO AgentEvaluation(id, eventId, connectionId, agentDefinitionId, triggerId, definitionRevision, triggerRevision,
      activationGeneration,status,reasonCode,explanation,configurationSnapshot,expiresAt,updatedAt)
    SELECT e.id, e.id, e.connectionId, v.agentDefinitionId, v.triggerId, 1,1,1,v.status,v.reasonCode,v.explanation,
      json_set(v.configurationSnapshot,'$.input.eventId',e.id),v.expiresAt,v.updatedAt
    FROM AgentEvent e, AgentEvaluation v WHERE v.eventId = ${eventId} AND e.id LIKE 'bulk-%'`;
  const query = candidateQuery(projectId);
  expect(await db.prisma.$queryRaw(candidateQuery(other.id))).toEqual([]);
  const keys = await db.prisma.$queryRaw<EventPosition[]>(query);
  expect(keys).toHaveLength(201);
  const next = candidateQuery(projectId, undefined, keys[199]);
  const nextKeys = await db.prisma.$queryRaw<EventPosition[]>(next);
  expect(nextKeys[0]?.id).toBe(keys[200]?.id);
  // Count ownership checks on the real SQLite statement. A LIMIT on a
  // temporary sort would still have to inspect all 5,001 evaluation owners.
  const reader = new Database(db.databasePath, { readonly: true });
  try {
    let visits = 0;
    reader.function('visit', (value: unknown) => {
      visits++;
      return value;
    });
    reader.exec(
      'CREATE TEMP VIEW AgentDefinition AS SELECT id, visit(projectId) AS projectId FROM main.AgentDefinition'
    );
    for (const statement of [query, next]) {
      visits = 0;
      expect(reader.prepare(statement.sql).all(...statement.values)).toHaveLength(201);
      expect(visits).toBe(201);
    }
  } finally {
    reader.close();
  }
  for (const statement of [query, next, candidateQuery(projectId, eventId)]) {
    const plan = await db.prisma.$queryRaw<Array<{ detail: string }>>(
      Prisma.sql`EXPLAIN QUERY PLAN ${statement}`
    );
    const steps = plan.map((row) => row.detail);
    expect(steps).not.toContainEqual(expect.stringContaining('TEMP B-TREE'));
    expect(steps).toContainEqual(expect.stringMatching(/^SEARCH v USING .*INDEX AgentEvaluation_/));
    expect(steps).toContainEqual(expect.stringMatching(/^SEARCH d USING .*INDEX /));
    if (statement === next) {
      expect(steps).toContainEqual(
        expect.stringMatching(/^SEARCH e USING .*INDEX AgentEvent_observedAt_id_key/)
      );
    }
  }
});
