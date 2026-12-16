import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runMigrations } from '@/backend/migrate';
import {
  candidateQuery,
  type EventPosition,
} from '@/backend/services/agent-definition/resources/automation-event-history.accessor';
import { createBatchFixture } from '@/backend/services/agent-definition/resources/testing/agent-batch.test-support';
import {
  createLedgerFixture,
  executionConfig,
} from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import {
  migrateToLastRelease,
  loadSeed,
  REPOSITORY_MIGRATIONS,
} from '@/backend/testing/upgrade/last-release';
import { agentEvaluationSnapshotSchema } from '@/shared/agent-runtime';
import { Prisma } from '@prisma-gen/client';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let membership: typeof import('../resources/agent-batch-membership');
beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.stubEnv('BASE_DIR', db.tempDir);
  runtime = await vi.importActual('../index');
  membership = await vi.importActual('../resources/agent-batch-membership');
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
  vi.unstubAllEnvs();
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
      agentDefinitions: { create: { id: 'sparse', name: 'Another', instructions: 'Help' } },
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
  const sparseQuery = candidateQuery(other.id);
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
    function checkVisits(statement: Prisma.Sql, count: number) {
      visits = 0;
      expect(reader.prepare(statement.sql).all(...statement.values)).toHaveLength(count);
      expect(visits).toBe(count);
    }
    checkVisits(sparseQuery, 0);
    const trigger = await db.prisma.agentTrigger.create({
      data: {
        agentDefinitionId: 'sparse',
        connectionId: github.connectionId,
        type: 'GITHUB_ISSUE',
        description: 'Labels',
        activationGeneration: 1,
        config: { version: 1, repositoryIds: ['repo-1'], actions: ['labeled'] },
      },
    });
    await github.evaluation(eventId, { agentDefinitionId: 'sparse', triggerId: trigger.id });
    checkVisits(sparseQuery, 1);
    for (const statement of [query, next]) {
      checkVisits(statement, 201);
    }
  } finally {
    reader.close();
  }
  for (const statement of [
    query,
    next,
    sparseQuery,
    candidateQuery(projectId, eventId),
    candidateQuery(projectId, eventId, keys[0]),
  ]) {
    const plan = await db.prisma.$queryRaw<Array<{ detail: string }>>(
      Prisma.sql`EXPLAIN QUERY PLAN ${statement}`
    );
    const steps = plan.map((row) => row.detail);
    expect(steps).not.toContainEqual(expect.stringContaining('TEMP B-TREE'));
    expect(steps).toContainEqual(
      expect.stringMatching(/^SEARCH v USING INDEX AgentEvaluation_projectHistory_idx /)
    );
    expect(steps).toContainEqual(
      expect.stringMatching(/^SEARCH m USING INDEX AgentBatchEvent_projectHistory_idx /)
    );
    expect(steps).toContainEqual(expect.stringMatching(/^SEARCH d USING .*INDEX /));
    expect(steps).toContainEqual(expect.stringMatching(/^SEARCH e USING .*INDEX /));
  }
});

it('validates shared members once per list scan and rechecks them on refresh', async () => {
  const fixture = await createBatchFixture(db, runtime);
  const opening = await fixture.post();
  await fixture.post('13.0');
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: fixture.definitionId },
  });
  const service = new runtime.AgentManagementService();
  using validate = vi.spyOn(membership, 'frozenBatchMembers');
  expect((await service.listEvents({ projectId })).items).toHaveLength(2);
  expect(validate).toHaveBeenCalledTimes(1);
  await db.prisma.agentEvent.update({
    where: { id: opening },
    data: { payloadExpiresAt: new Date(0) },
  });
  expect((await service.listEvents({ projectId })).items).toEqual([]);
  expect(validate).toHaveBeenCalledTimes(2);
});

it('bounds probes and resumes the ordered merge in a project with only settled batches', async () => {
  const fixture = await createBatchFixture(db, runtime);
  await fixture.post();
  const now = new Date(Date.now() + 15_000);
  await new runtime.AgentBatchEvaluationService({
    now: () => now,
    resolveExecution: async () => executionConfig,
    resolveSlackContext: async () => ({ status: 'RESOLVED', context: [] }),
  }).evaluateDue(new AbortController().signal);
  const { projectId } = await db.prisma.agentDefinition.findFirstOrThrow();
  const event = await db.prisma.agentEvent.findFirstOrThrow();
  const decision = await db.prisma.agentEvaluation.findFirstOrThrow();
  const batch = await db.prisma.agentBatch.findFirstOrThrow({ where: { status: 'SETTLED' } });
  const snapshot = agentEvaluationSnapshotSchema.parse(decision.configurationSnapshot);
  // Clone the singleton in bulk, preserving tied observation times.
  const ids = Array.from({ length: 400 }, (_, i) => `group-${i}`);
  await db.prisma.agentEvent.createMany({
    data: ids.map((id, i) => ({
      ...event,
      id,
      providerEventId: id,
      slackReceiptOrder: i + 2,
      payload: event.payload ?? {},
    })),
  });
  await db.prisma.agentEvaluation.createMany({
    data: ids.map((id) => ({
      ...decision,
      id,
      eventId: id,
      runId: null,
      classifier: undefined,
      configurationSnapshot: { ...snapshot, input: { ...snapshot.input, eventId: id } },
    })),
  });
  await db.prisma.agentBatch.createMany({
    data: ids.map((id) => ({
      ...batch,
      id,
      openingEventId: id,
      evaluationId: id,
      policy: batch.policy ?? {},
    })),
  });
  await db.prisma.agentBatchEvent.createMany({
    data: ids.map((id) => ({
      batchId: id,
      eventId: id,
      connectionId: batch.connectionId,
      triggerId: batch.triggerId,
      role: 'TRIGGER',
      position: 1,
    })),
  });
  const reader = new Database(db.databasePath, { readonly: true });
  try {
    let visits = 0;
    reader.function('visit', () => ++visits);
    reader.exec('CREATE TEMP VIEW AgentBatch AS SELECT * FROM main.AgentBatch WHERE visit()');
    const query = candidateQuery(projectId);
    expect(reader.prepare(query.sql).all(...query.values)).toHaveLength(201);
    // The merge may have one buffered head from the other stream.
    expect(visits).toBeGreaterThanOrEqual(201);
    expect(visits).toBeLessThanOrEqual(202);
  } finally {
    reader.close();
  }
  const service = new runtime.AgentManagementService();
  const input = { projectId, limit: 100 };
  const first = await service.listEvents(input);
  const second = await service.listEvents({ ...input, cursor: first.nextCursor ?? '' });
  expect([...first.items, ...second.items].map((row) => row.id)).toEqual(
    ids.sort().reverse().slice(0, 200)
  );
});

it('keeps index keys in sync with the owner and observation time', async () => {
  const github = await createLedgerFixture(db, runtime);
  const eventId = await github.event();
  await github.evaluation(eventId);
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: github.definitionId },
  });
  const newOwner = await db.prisma.project.create({
    data: { name: 'New owner', slug: 'new-owner', repoPath: '/new', worktreeBasePath: '/new-wt' },
  });
  const observedAt = new Date('2026-02-11T11:11:00Z');
  await db.prisma.agentDefinition.update({
    where: { id: github.definitionId },
    data: { projectId: newOwner.id },
  });
  await db.prisma.agentEvent.update({ where: { id: eventId }, data: { observedAt } });
  const service = new runtime.AgentManagementService();
  expect((await service.listEvents({ projectId })).items).toEqual([]);
  expect((await service.listEvents({ projectId: newOwner.id })).items).toMatchObject([
    { id: eventId, observedAt: observedAt.toISOString() },
  ]);
});

it('checks actual project ownership even if an evaluation has a corrupted history key', async () => {
  const github = await createLedgerFixture(db, runtime);
  const eventId = await github.event();
  await github.evaluation(eventId);
  await db.prisma
    .$executeRaw`UPDATE AgentEvaluation SET historyProjectId='wrong' WHERE eventId=${eventId}`;
  const service = new runtime.AgentManagementService();
  expect((await service.listEvents({ projectId: 'wrong' })).items).toEqual([]);
  await expect(service.eventDetail({ projectId: 'wrong', eventId })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

it('backfills existing evaluation history when the last release is upgraded', () => {
  const databasePath = join(db.tempDir, 'history-upgrade.db');
  migrateToLastRelease(databasePath);
  loadSeed(databasePath);
  runMigrations({ databasePath, migrationsPath: REPOSITORY_MIGRATIONS, log: () => undefined });
  const reader = new Database(databasePath, { readonly: true });
  try {
    const rows = reader
      .prepare(`SELECT v.id FROM AgentEvaluation v JOIN AgentDefinition d ON d.id=v.agentDefinitionId
      JOIN AgentEvent e ON e.id=v.eventId WHERE v.historyProjectId=d.projectId AND v.historyObservedAt=e.observedAt`)
      .all();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBe(reader.prepare('SELECT COUNT(*) FROM AgentEvaluation').pluck().get());
  } finally {
    reader.close();
  }
}, 30_000);
