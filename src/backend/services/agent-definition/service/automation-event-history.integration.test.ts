import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { candidateQuery } from '@/backend/services/agent-definition/resources/automation-event-history.accessor';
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

it('uses indexed project and event joins across projects', async () => {
  const github = await createLedgerFixture(db, runtime);
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: github.definitionId },
  });
  const eventId = await github.event();
  await github.evaluation(eventId);
  await db.prisma.project.create({
    data: {
      name: 'Second',
      slug: 'second',
      repoPath: '/second',
      worktreeBasePath: '/second-wt',
      agentDefinitions: { create: { name: 'Another', instructions: 'Help' } },
    },
  });
  for (const id of [undefined, eventId]) {
    const plan = await db.prisma.$queryRaw<Array<{ detail: string }>>(
      Prisma.sql`EXPLAIN QUERY PLAN ${candidateQuery(projectId, id)}`
    );
    const steps = plan.map((row) => row.detail);
    expect(steps.some((step) => /^SCAN [dev]\b/.test(step))).toBe(false);
    expect(steps.some((step) => step.startsWith('SEARCH v USING INDEX AgentEvaluation_'))).toBe(
      true
    );
  }
});
