import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  createLedgerFixture,
  validatedIntent,
} from '@/backend/services/agent-definition/resources/testing/agent-ledger.test-support';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';

let db: IntegrationDatabase;
let runtime: typeof import('../index');
let fixture: Awaited<ReturnType<typeof createLedgerFixture>>;
let service: InstanceType<typeof runtime.AgentProposalService>;
beforeAll(async () => {
  db = await createIntegrationDatabase();
  runtime = await vi.importActual<typeof import('../index')>('../index');
  service = new runtime.AgentProposalService();
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  fixture = await createLedgerFixture(db, runtime);
});

async function author(twoTriggers = false) {
  const original = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: fixture.definitionId },
  });
  const workspace = await db.prisma.workspace.create({
    data: { projectId: original.projectId, name: 'Author' },
  });
  const proposed = await service.propose({
    workspaceId: workspace.id,
    specification: {
      name: 'Saved agent',
      instructions: 'Original task',
      executionConfig: { version: 1, provider: 'CLAUDE', model: 'sonnet' },
      triggers: [
        {
          id: 'first',
          type: 'GITHUB_ISSUE',
          connectionId: fixture.connectionId,
          description: 'Agent label',
          config: { version: 1, repositoryIds: ['repo-1'], actions: ['labeled'] },
        },
        ...(twoTriggers
          ? [
              {
                id: 'second',
                type: 'GITHUB_ISSUE',
                connectionId: fixture.connectionId,
                description: 'Independent label',
                config: { version: 1, repositoryIds: ['repo-1'], actions: ['labeled'] },
              },
            ]
          : []),
      ],
    },
  });
  const accepted = await service.create({
    workspaceId: workspace.id,
    proposalId: proposed.id,
    revision: 1,
    specification: proposed.specification,
  });
  const definitionId = accepted.agentDefinitionId!;
  const trigger = await db.prisma.agentTrigger.findFirstOrThrow({
    where: { agentDefinitionId: definitionId },
    orderBy: { id: 'asc' },
  });
  await db.prisma.agentDefinition.update({
    where: { id: definitionId },
    data: { isEnabled: true, validatedIntent: validatedIntent() },
  });
  await db.prisma.agentTrigger.update({
    where: { id: trigger.id },
    data: {
      isEnabled: true,
      activationState: 'ACTIVE',
      activationGeneration: 1,
      activationBoundary: { provider: 'GITHUB', headEventId: null, sourceOrder: 0 },
    },
  });
  return { workspaceId: workspace.id, proposal: accepted, definitionId, triggerId: trigger.id };
}

it('pauses execution edits, advances revisions, cancels queued work and preserves claimed snapshots', async () => {
  const saved = await author();
  await fixture.admit(await fixture.event('active'), {
    agentDefinitionId: saved.definitionId,
    triggerId: saved.triggerId,
  });
  const claim = await runtime.claimNextRun();
  expect(claim.status).toBe('CLAIMED');
  await fixture.admit(await fixture.event('waiting'), {
    agentDefinitionId: saved.definitionId,
    triggerId: saved.triggerId,
  });
  await service.update({
    workspaceId: saved.workspaceId,
    proposalId: saved.proposal.id,
    revision: 1,
    specification: { ...saved.proposal.specification, instructions: 'Changed task' },
  });
  expect(
    await db.prisma.agentDefinition.findUniqueOrThrow({ where: { id: saved.definitionId } })
  ).toMatchObject({ definitionRevision: 2 });
  expect(
    await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: saved.triggerId } })
  ).toMatchObject({ isEnabled: false, activationState: 'PAUSED', activationGeneration: 2 });
  const runs = await db.prisma.agentRun.findMany({
    where: { agentDefinitionId: saved.definitionId },
  });
  expect(runs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 'RUNNING',
        definitionRevision: 1,
        definitionSnapshot: expect.objectContaining({ instructions: 'Original task' }),
      }),
      expect.objectContaining({ status: 'CANCELLED', reasonCode: 'STALE_REVISION' }),
    ])
  );
});

it('preserves activation and queued snapshots across a cosmetic name edit', async () => {
  const saved = await author();
  await fixture.admit(await fixture.event(), {
    agentDefinitionId: saved.definitionId,
    triggerId: saved.triggerId,
  });
  await service.update({
    workspaceId: saved.workspaceId,
    proposalId: saved.proposal.id,
    revision: 1,
    specification: { ...saved.proposal.specification, name: 'Renamed agent' },
  });
  expect(
    await db.prisma.agentDefinition.findUniqueOrThrow({ where: { id: saved.definitionId } })
  ).toMatchObject({ name: 'Renamed agent', definitionRevision: 1 });
  expect(
    await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: saved.triggerId } })
  ).toMatchObject({
    isEnabled: true,
    activationState: 'ACTIVE',
    activationGeneration: 1,
    triggerRevision: 1,
  });
  expect(await db.prisma.agentRun.findFirstOrThrow()).toMatchObject({
    status: 'QUEUED',
    definitionSnapshot: { name: 'Saved agent' },
  });
  expect(await runtime.claimNextRun()).toMatchObject({ status: 'CLAIMED' });
});

it('invalidates only the edited trigger and preserves the other trigger and queued run', async () => {
  const saved = await author(true);
  const untouched = await db.prisma.agentTrigger.findFirstOrThrow({
    where: {
      agentDefinitionId: saved.definitionId,
      id: { not: saved.triggerId },
    },
  });
  const untouchedBefore = await db.prisma.agentTrigger.update({
    where: { id: untouched.id },
    data: {
      isEnabled: true,
      activationState: 'ACTIVE',
      activationGeneration: 1,
      activationBoundary: { provider: 'GITHUB', headEventId: null, sourceOrder: 0 },
    },
  });
  const firstEvent = await fixture.event('first-trigger');
  await fixture.evaluation(firstEvent, {
    agentDefinitionId: saved.definitionId,
    triggerId: untouched.id,
    status: 'SKIPPED',
  });
  await fixture.admit(firstEvent, {
    agentDefinitionId: saved.definitionId,
    triggerId: saved.triggerId,
  });
  const secondEvent = await fixture.event('second-trigger');
  await fixture.evaluation(secondEvent, {
    agentDefinitionId: saved.definitionId,
    triggerId: saved.triggerId,
    status: 'SKIPPED',
  });
  const secondRun = await fixture.admit(secondEvent, {
    agentDefinitionId: saved.definitionId,
    triggerId: untouched.id,
  });
  if (secondRun.status !== 'ADMITTED') {
    throw new Error(JSON.stringify(secondRun));
  }
  const runBefore = await db.prisma.agentRun.findUniqueOrThrow({ where: { id: secondRun.runId } });
  await service.update({
    workspaceId: saved.workspaceId,
    proposalId: saved.proposal.id,
    revision: 1,
    specification: {
      ...saved.proposal.specification,
      triggers: saved.proposal.specification.triggers.map((trigger) =>
        trigger.id === 'first' ? { ...trigger, filterInstructions: 'Only urgent reports' } : trigger
      ),
    },
  });
  expect(
    await db.prisma.agentDefinition.findUniqueOrThrow({ where: { id: saved.definitionId } })
  ).toMatchObject({ definitionRevision: 1 });
  expect(
    await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: saved.triggerId } })
  ).toMatchObject({ triggerRevision: 2, activationGeneration: 2, isEnabled: false });
  expect(
    await db.prisma.agentRun.findFirstOrThrow({ where: { triggerId: saved.triggerId } })
  ).toMatchObject({ status: 'CANCELLED', reasonCode: 'STALE_REVISION' });
  expect(await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: untouched.id } })).toEqual(
    untouchedBefore
  );
  expect(await db.prisma.agentRun.findUniqueOrThrow({ where: { id: secondRun.runId } })).toEqual(
    runBefore
  );
  expect(runBefore.status).toBe('QUEUED');
});

it.each(['GITHUB', 'SLACK', 'SCHEDULE'] as const)(
  'preserves evaluated history when changing a trigger source to %s',
  async (target) => {
    const saved = await author();
    const ownership = { agentDefinitionId: saved.definitionId, triggerId: saved.triggerId };
    await fixture.admit(await fixture.event('claimed'), ownership);
    const claim = await runtime.claimNextRun();
    if (claim.status !== 'CLAIMED') {
      throw new Error(JSON.stringify(claim));
    }
    const claimedBefore = await db.prisma.agentRun.findUniqueOrThrow({
      where: { id: claim.runId },
    });
    await fixture.admit(await fixture.event('waiting'), ownership);
    for (const decision of [
      {
        status: 'SKIPPED',
        reasonCode: 'FILTER_SKIPPED',
        explanation: 'This event did not match the trigger.',
      },
      {
        status: 'ERROR',
        reasonCode: 'EVALUATION_FAILED',
        explanation: 'Evaluation failed before a match decision.',
      },
    ] as const) {
      await fixture.evaluation(await fixture.event(decision.status), { ...ownership, ...decision });
    }
    const historyBefore = await db.prisma.agentEvaluation.findMany({
      where: { triggerId: saved.triggerId },
      orderBy: { id: 'asc' },
    });
    const connection =
      target === 'SCHEDULE'
        ? null
        : await db.prisma.agentConnection.create({
            data: {
              provider: target,
              externalId: target === 'SLACK' ? 'T-second' : 'gh:repo-2',
              name: 'Second source',
              credentialsEncrypted: target === 'SLACK' ? 'encrypted' : null,
            },
          });
    const originalTrigger = saved.proposal.specification.triggers[0];
    if (!originalTrigger) {
      throw new Error('The saved trigger is missing');
    }
    const replacement =
      target === 'SCHEDULE'
        ? {
            id: originalTrigger.id,
            type: 'SCHEDULE',
            description: 'Daily',
            config: { version: 1, cadence: 'DAILY' },
          }
        : target === 'SLACK'
          ? {
              id: originalTrigger.id,
              type: 'SLACK_MESSAGE',
              description: 'Feedback',
              connectionId: connection?.id,
              config: { version: 1, channelIds: ['C-second'] },
            }
          : {
              ...originalTrigger,
              connectionId: connection?.id,
              config: { version: 1, repositoryIds: ['repo-2'], actions: ['labeled'] },
            };
    await service.update({
      workspaceId: saved.workspaceId,
      proposalId: saved.proposal.id,
      revision: 1,
      specification: { ...saved.proposal.specification, triggers: [replacement] },
    });
    expect(
      await db.prisma.agentTrigger.findUniqueOrThrow({ where: { id: saved.triggerId } })
    ).toMatchObject({
      connectionId: connection?.id ?? null,
      isEnabled: false,
      activationState: 'PAUSED',
      activationGeneration: 2,
      triggerRevision: 2,
    });
    expect(
      await db.prisma.agentEvaluation.findMany({
        where: { triggerId: saved.triggerId },
        orderBy: { id: 'asc' },
      })
    ).toEqual(historyBefore);
    expect(historyBefore).toHaveLength(4);
    expect(
      historyBefore.every((evaluation) => evaluation.connectionId === fixture.connectionId)
    ).toBe(true);
    expect(await db.prisma.agentRun.findUniqueOrThrow({ where: { id: claim.runId } })).toEqual(
      claimedBefore
    );
    expect(
      await db.prisma.agentRun.findFirstOrThrow({
        where: { triggerId: saved.triggerId, id: { not: claim.runId } },
      })
    ).toMatchObject({
      status: 'CANCELLED',
      reasonCode: 'STALE_REVISION',
      triggerSnapshot: { connectionId: fixture.connectionId },
    });
  }
);

it('accepts a proposal with reaction settings, then pauses active rules when those settings change', async () => {
  const { projectId } = await db.prisma.agentDefinition.findUniqueOrThrow({
    where: { id: fixture.definitionId },
  });
  const { id: connectionId } = await db.prisma.agentConnection.create({
    data: {
      provider: 'SLACK',
      externalId: 'T-reactions',
      name: 'Company',
      credentialsEncrypted: 'bot',
      appCredentialsEncrypted: 'app',
      appId: 'A1',
      sourceState: {
        create: {
          isReady: true,
          cursor: { version: 1, provider: 'SLACK', gaps: [] },
          health: { state: 'READY', reasonCode: null, updatedAt: new Date().toISOString() },
        },
      },
    },
  });
  const workspace = await db.prisma.workspace.create({ data: { projectId, name: 'Author' } });
  const proposal = await service.propose({
    workspaceId: workspace.id,
    specification: {
      name: 'Support reactions',
      slackReactionSettings: { version: 1, defaultReplyPolicy: 'THREAD', notifyQuestion: true },
      triggers: [
        {
          id: 'diagnose',
          type: 'SLACK_REACTION',
          connectionId,
          description: 'Diagnose',
          config: {
            version: 1,
            channelIds: ['C1'],
            emoji: 'mag',
            promptTemplate: 'Diagnose the issue',
          },
        },
      ],
    },
  });
  const accepted = await service.create({
    workspaceId: workspace.id,
    proposalId: proposal.id,
    revision: proposal.revision,
    specification: proposal.specification,
  });
  const agentId = accepted.agentDefinitionId;
  if (!agentId) {
    throw new Error('Expected an accepted proposal');
  }
  const created = await new runtime.AgentManagementService().get({ projectId, agentId });
  expect(created.specification).toMatchObject({
    instructions: 'Use the matched Slack rule’s task prompt.',
    slackReactionSettings: {
      defaultReplyPolicy: 'THREAD',
      notifyOutcome: true,
      notifyQuestion: true,
    },
  });
  expect(created.configuredTriggers).toMatchObject([
    { activationState: 'PAUSED', isEnabled: false },
  ]);
  await db.prisma.agentDefinition.update({
    where: { id: agentId },
    data: { isEnabled: true, validatedIntent: validatedIntent() },
  });
  await db.prisma.agentTrigger.updateMany({
    where: { agentDefinitionId: agentId },
    data: {
      isEnabled: true,
      activationState: 'ACTIVE',
      activationGeneration: 1,
      activationBoundary: {
        provider: 'SLACK',
        workspaceId: 'T-reactions',
        appId: 'A1',
        channels: [{ channelId: 'C1', eventTs: '1700000000.000100' }],
      },
    },
  });
  await service.update({
    workspaceId: workspace.id,
    proposalId: proposal.id,
    revision: accepted.revision,
    specification: {
      ...accepted.specification,
      slackReactionSettings: { version: 1, defaultReplyPolicy: 'READ_ONLY' },
    },
  });
  expect(await new runtime.AgentManagementService().get({ projectId, agentId })).toMatchObject({
    definitionRevision: 2,
    managementRevision: 2,
    specification: {
      slackReactionSettings: { defaultReplyPolicy: 'READ_ONLY', notifyQuestion: false },
    },
    configuredTriggers: [{ activationState: 'PAUSED', isEnabled: false, activationGeneration: 2 }],
  });
});
