import { beforeEach, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { redObservation } from '@/shared/pr-monitoring.test-helpers';
import { prMonitoringEventPayloadSchema } from '@/shared/schemas/pr-event.schema';
import { prEventBackupSchema } from '@/shared/schemas/pr-monitoring-backup.schema';
import { seedDeliveryWorkspace } from './testing/workspace-pr-delivery';
import { workspaceNotificationAccessor as mail } from './workspace-notification.accessor';
import { workspacePrDeliveryAccessor } from './workspace-pr-delivery.accessor';
import { workspacePrEventAccessor } from './workspace-pr-event.accessor';
import { workspaceRatchetAccessor } from './workspace-ratchet.accessor';

const db = useIntegrationDatabase();
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

beforeEach(() => seedDeliveryWorkspace(db.prisma));
async function fact() {
  const [id] = await db.prisma.$transaction((tx) =>
    workspacePrEventAccessor.insert(tx, 'w', 'p', [
      {
        kind: 'CI_FAILED',
        deduplicationKey: 'failure',
        payload: {
          kind: 'CI_FAILED',
          target: { workspaceId: 'w', prId: 'p' },
          observation: redObservation,
        },
      },
    ])
  );
  if (!id) {
    throw new Error('Missing event');
  }
  return id;
}
async function mainBatchFacts() {
  const first = await fact();
  const [second] = await db.prisma.$transaction((tx) =>
    workspacePrEventAccessor.insert(tx, 'w', 'p2', [
      {
        kind: 'CI_FAILED',
        deduplicationKey: 'second',
        payload: {
          kind: 'CI_FAILED',
          target: { workspaceId: 'w', prId: 'p2' },
          observation: redObservation,
        },
      },
    ])
  );
  if (!second) {
    throw new Error('Missing sibling');
  }
  return [first, second];
}
it('stores one frozen multi-PR batch and rejects incomplete membership or stale settlement', async () => {
  const id = await fact();
  const [second] = await db.prisma.$transaction((tx) =>
    workspacePrEventAccessor.insert(tx, 'w', 'p2', [
      {
        kind: 'CI_FAILED',
        deduplicationKey: 'failure-p2',
        payload: {
          kind: 'CI_FAILED',
          target: { workspaceId: 'w', prId: 'p2' },
          observation: redObservation,
        },
      },
    ])
  );
  if (!second) {
    throw new Error('Missing second fact');
  }
  const request = { workspaceId: 'w', prId: null, bindingRevision: 0 };
  const input = {
    deliveryId: 'batch',
    sessionId: 'main',
    eventIds: [id, second],
    text: 'exact frozen multi PR message',
  };
  expect(await workspacePrDeliveryAccessor.claimDelivery(request, input)).toMatchObject({
    attempt: 1,
  });
  const physical = await db.prisma.workspacePREvent.findMany({ where: { batchId: 'batch' } });
  expect(physical.map((e) => e.deliveryText)).toEqual([null, null]);
  expect(await workspacePrEventAccessor.listPending('w')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, deliveryText: input.text, state: 'DISPATCHING', attempts: 1 }),
      expect.objectContaining({
        id: second,
        deliveryText: input.text,
        state: 'DISPATCHING',
        attempts: 1,
      }),
    ])
  );
  await workspacePrDeliveryAccessor.settleDelivery({
    ...input,
    bindingRevision: 0,
    attempt: 1,
    result: 'retry',
  });
  expect(
    await workspacePrDeliveryAccessor.claimDelivery(request, { ...input, eventIds: [id] })
  ).toBeNull();
  expect(await workspacePrDeliveryAccessor.claimDelivery(request, input)).toMatchObject({
    attempt: 2,
  });
  expect(
    await workspacePrDeliveryAccessor.settleDelivery({
      ...input,
      bindingRevision: 0,
      attempt: 1,
      result: 'delivered',
    })
  ).toBe(false);
  expect(await workspacePrEventAccessor.listPending('w')).toHaveLength(2);
  expect(await workspaceRatchetAccessor.findSnapshotProjection('w')).toMatchObject({
    prMonitoring: { pendingEventCount: 2 },
  });
  expect(
    await workspacePrDeliveryAccessor.settleDelivery({
      ...input,
      bindingRevision: 0,
      attempt: 2,
      result: 'delivered',
    })
  ).toBe(true);
  expect(await workspacePrEventAccessor.listPending('w')).toHaveLength(0);
  expect(await workspaceRatchetAccessor.findSnapshotProjection('w')).toMatchObject({
    prMonitoring: { pendingEventCount: 0 },
  });
});

it('settles provider acceptance after a crash before the database acknowledgement without resending', async () => {
  const eventIds = await mainBatchFacts();
  const request = { workspaceId: 'w', prId: null, bindingRevision: 0 };
  const input = {
    deliveryId: 'accepted-before-crash',
    sessionId: 'main',
    eventIds,
    text: 'accepted prompt',
  };
  expect(await workspacePrDeliveryAccessor.claimDelivery(request, input)).toMatchObject({
    attempt: 1,
  });
  // Provider has the receipt; the process dies before settleDelivery runs.
  expect(await workspacePrDeliveryAccessor.recoverClaim(input.deliveryId, true)).toEqual({
    count: 2,
    status: 'recovered',
  });
  expect(await workspacePrDeliveryAccessor.claimDelivery(request, input)).toBeNull();
  expect(await workspacePrEventAccessor.listPending('w')).toEqual([]);
  expect(
    await db.prisma.workspacePRDelivery.findUnique({ where: { id: input.deliveryId } })
  ).toMatchObject({
    state: 'DELIVERED',
    attempts: 1,
    eventIds,
    text: input.text,
    providerSessionId: 'main-provider',
  });
});

it.each(['lost', 'added legacy member'])(
  'blocks settlement, retry and competing claims when membership is %s',
  async (damage) => {
    const eventIds = await mainBatchFacts();
    const request = { workspaceId: 'w', prId: null, bindingRevision: 0 };
    const input = {
      deliveryId: 'damaged-membership',
      sessionId: 'main',
      eventIds,
      text: 'frozen before corruption',
    };
    await workspacePrDeliveryAccessor.claimDelivery(request, input);
    if (damage === 'lost') {
      await db.prisma.workspacePREvent.delete({ where: { id: eventIds[1] } });
    } else {
      const original = await db.prisma.workspacePREvent.findUniqueOrThrow({
        where: { id: eventIds[0] },
      });
      await db.prisma.workspacePREvent.create({
        data: {
          ...original,
          payload: prMonitoringEventPayloadSchema.parse(original.payload),
          id: 'unexpected-legacy',
          deduplicationKey: 'unexpected',
          batchId: null,
          deliveryId: input.deliveryId,
        },
      });
    }
    expect(await workspacePrDeliveryAccessor.recoverClaim(input.deliveryId, true)).toEqual({
      count: 0,
      status: 'identity_mismatch',
    });
    expect(
      await workspacePrDeliveryAccessor.settleDelivery({
        ...input,
        bindingRevision: 0,
        attempt: 1,
        result: 'retry',
      })
    ).toBe(false);
    expect(
      await db.prisma.workspacePRDelivery.findUnique({ where: { id: input.deliveryId } })
    ).toMatchObject({ state: 'BLOCKED', eventIds, text: input.text, attempts: 1 });
    const remaining = await db.prisma.workspacePREvent.findMany({ where: { workspaceId: 'w' } });
    const deliveries = await db.prisma.workspacePRDelivery.findMany({
      where: { workspaceId: 'w' },
    });
    expect(() => workspacePrEventAccessor.exportEvents(remaining, deliveries)).toThrow(
      'Cannot export incomplete PR delivery membership'
    );
    expect(
      await workspacePrDeliveryAccessor.claimDelivery(request, {
        ...input,
        deliveryId: 'replacement',
        eventIds: [eventIds[0]!],
      })
    ).toBeNull();
  }
);

it('does not reset or settle inconsistent legacy receipt evidence on resume', async () => {
  const eventIds = await mainBatchFacts();
  for (const [index, id] of eventIds.entries()) {
    await db.prisma.workspacePREvent.update({
      where: { id },
      data: {
        deliveryId: 'legacy-inconsistent',
        deliverySessionId: 'main',
        deliveryProvider: 'CLAUDE',
        deliveryProviderSessionId: 'main-provider',
        deliveryBindingRevision: 0,
        deliveryText: index === 0 ? 'original' : 'contradictory',
        attempts: 3,
        state: 'PENDING',
      },
    });
  }
  await db.prisma.$transaction((tx) => workspacePrDeliveryAccessor.renewRetryAllowance(tx, 'w'));
  expect(await workspacePrDeliveryAccessor.recoverClaim('legacy-inconsistent', true)).toEqual({
    count: 0,
    status: 'identity_mismatch',
  });
  expect(
    await db.prisma.workspacePREvent.findMany({
      where: { deliveryId: 'legacy-inconsistent' },
      orderBy: { deliveryText: 'asc' },
      select: { attempts: true, deliveryText: true },
    })
  ).toEqual([
    { attempts: 3, deliveryText: 'contradictory' },
    { attempts: 3, deliveryText: 'original' },
  ]);
});

it('round trips a normalized frozen batch through the compatible event backup without losing receipts', async () => {
  const eventIds = await mainBatchFacts();
  const input = {
    deliveryId: 'backup-receipt',
    sessionId: 'main',
    eventIds,
    text: 'immutable backup message',
  };
  const request = { workspaceId: 'w', prId: null, bindingRevision: 0 };
  await workspacePrDeliveryAccessor.claimDelivery(request, input);
  const rows = await db.prisma.workspacePREvent.findMany({ where: { workspaceId: 'w' } });
  const deliveries = await db.prisma.workspacePRDelivery.findMany({ where: { workspaceId: 'w' } });
  const events = workspacePrEventAccessor
    .exportEvents(rows, deliveries)
    .map(({ batchId: _batchId, ...event }) =>
      prEventBackupSchema.parse({
        ...event,
        createdAt: event.createdAt.toISOString(),
        claimedAt: event.claimedAt?.toISOString() ?? null,
        deliveredAt: event.deliveredAt?.toISOString() ?? null,
      })
    );
  await db.prisma.workspacePREvent.deleteMany({ where: { workspaceId: 'w' } });
  await db.prisma.workspacePRDelivery.deleteMany({ where: { workspaceId: 'w' } });
  await db.prisma.$transaction((tx) => workspacePrDeliveryAccessor.restoreBackup(tx, 'w', events));
  expect(
    await db.prisma.workspacePRDelivery.findUnique({ where: { id: input.deliveryId } })
  ).toMatchObject({
    state: 'DISPATCHING',
    eventIds,
    text: input.text,
    attempts: 1,
    provider: 'CLAUDE',
    providerSessionId: 'main-provider',
    bindingRevision: 0,
  });
  expect(await workspacePrDeliveryAccessor.claimDelivery(request, input)).toBeNull();
  expect(await workspacePrDeliveryAccessor.recoverClaim(input.deliveryId, true)).toEqual({
    count: 2,
    status: 'recovered',
  });
  expect(await workspacePrEventAccessor.listPending('w')).toEqual([]);
});

it('rolls back a restore that collides with an existing delivery identity', async () => {
  const [id] = await mainBatchFacts();
  await workspacePrDeliveryAccessor.claimDelivery(
    { workspaceId: 'w', prId: null, bindingRevision: 0 },
    { deliveryId: 'collision', sessionId: 'main', eventIds: [id!], text: 'original' }
  );
  const rows = await db.prisma.workspacePREvent.findMany({ where: { batchId: 'collision' } });
  const deliveries = await db.prisma.workspacePRDelivery.findMany({ where: { id: 'collision' } });
  const events = workspacePrEventAccessor
    .exportEvents(rows, deliveries)
    .map(({ batchId: _batchId, ...event }) =>
      prEventBackupSchema.parse({
        ...event,
        id: 'imported-event',
        deduplicationKey: 'imported-fact',
        createdAt: event.createdAt.toISOString(),
        claimedAt: event.claimedAt?.toISOString() ?? null,
        deliveredAt: null,
      })
    );
  await expect(
    db.prisma.$transaction((tx) => workspacePrDeliveryAccessor.restoreBackup(tx, 'w', events))
  ).rejects.toThrow('Imported PR event or delivery identity already exists');
  expect(
    await db.prisma.workspacePREvent.findUnique({ where: { id: 'imported-event' } })
  ).toBeNull();
  expect(
    await db.prisma.workspacePRDelivery.findUnique({ where: { id: 'collision' } })
  ).toMatchObject({ state: 'DISPATCHING', text: 'original', attempts: 1 });
});

it('preserves explicit workspace deletion cascade for normalized batches', async () => {
  const eventIds = await mainBatchFacts();
  await workspacePrDeliveryAccessor.claimDelivery(
    { workspaceId: 'w', prId: null, bindingRevision: 0 },
    { deliveryId: 'deletion', sessionId: 'main', eventIds, text: 'frozen' }
  );
  await db.prisma.workspace.delete({ where: { id: 'w' } });
  expect(await db.prisma.workspacePREvent.count()).toBe(0);
  expect(await db.prisma.workspacePRDelivery.count()).toBe(0);
  expect(await db.prisma.workspace.findUnique({ where: { id: 'other' } })).not.toBeNull();
});

it('cannot cascade another workspace event through a quarantined cross-workspace legacy receipt', async () => {
  const original = await fact();
  await db.prisma.workspacePREvent.update({
    where: { id: original },
    data: { deliveryId: 'shared-legacy-receipt' },
  });
  await db.prisma.workspacePREvent.create({
    data: {
      id: 'other-evidence',
      workspaceId: 'other',
      kind: 'MONITORING_ENABLED',
      deduplicationKey: 'other',
      deliveryId: 'shared-legacy-receipt',
      payload: {
        kind: 'MONITORING_ENABLED',
        workspaceId: 'other',
        bindingRevision: 0,
        replyToPrComments: true,
      },
    },
  });
  expect(await workspacePrDeliveryAccessor.recoverClaim('shared-legacy-receipt', true)).toEqual({
    count: 0,
    status: 'identity_mismatch',
  });
  await expect(db.prisma.workspace.delete({ where: { id: 'w' } })).rejects.toThrow(/foreign key/i);
  expect(
    await db.prisma.workspacePREvent.findUnique({ where: { id: 'other-evidence' } })
  ).toMatchObject({ workspaceId: 'other', deliveryId: 'shared-legacy-receipt' });
});

it.each([null, ''])(
  'holds legacy frozen evidence with receipt %s instead of resetting or requeueing it',
  async (receipt) => {
    const id = await fact();
    await db.prisma.workspacePREvent.update({
      where: { id },
      data: {
        attempts: 3,
        deliveryId: receipt,
        deliveryText: 'frozen without receipt',
        deliverySessionId: 'main',
        deliveryProvider: 'CLAUDE',
        deliveryProviderSessionId: 'main-provider',
        deliveryBindingRevision: 0,
      },
    });
    const before = await db.prisma.workspacePREvent.findUnique({ where: { id } });
    expect(
      await workspacePrDeliveryAccessor.claimDelivery(
        { workspaceId: 'w', prId: null, bindingRevision: 0 },
        { deliveryId: 'replacement-receipt', sessionId: 'main', eventIds: [id], text: 'new text' }
      )
    ).toBeNull();
    await db.prisma.$transaction(async (tx) => {
      await workspacePrDeliveryAccessor.renewRetryAllowance(tx, 'w');
      await workspacePrEventAccessor.supersede(tx, [id]);
      await workspacePrEventAccessor.cancelInTransaction(tx, 'w');
    });
    expect(await db.prisma.workspacePREvent.findUnique({ where: { id } })).toEqual(before);
  }
);

it('rejects an export member linked only through a legacy receipt field', async () => {
  const eventIds = await mainBatchFacts();
  const deliveryId = 'lost-explicit-membership';
  await workspacePrDeliveryAccessor.claimDelivery(
    { workspaceId: 'w', prId: null, bindingRevision: 0 },
    { deliveryId, sessionId: 'main', eventIds, text: 'frozen' }
  );
  await db.prisma.workspacePREvent.update({
    where: { id: eventIds[0] },
    data: { batchId: null, deliveryId },
  });
  const events = await db.prisma.workspacePREvent.findMany({ where: { workspaceId: 'w' } });
  const deliveries = await db.prisma.workspacePRDelivery.findMany({ where: { id: deliveryId } });
  expect(() => workspacePrEventAccessor.exportEvents(events, deliveries)).toThrow(
    'Cannot export incomplete PR delivery membership'
  );
  expect(
    await db.prisma.workspacePRDelivery.findUnique({ where: { id: deliveryId } })
  ).toMatchObject({ state: 'DISPATCHING', eventIds });
});

it('keeps a mixed receipt after the PR acknowledgement fails', async () => {
  const request = { workspaceId: 'w', prId: null, bindingRevision: 0 };
  const batch = { deliveryId: 'pr', sessionId: 'main', eventIds: [await fact()], text: 'body' };
  const delivery = await workspacePrDeliveryAccessor.claimDelivery(request, batch);
  if (!delivery) {
    throw new Error('Missing PR delivery');
  }
  const wake = { workspaceId: 'w', claimId: 'wake', revision: 1 };
  await db.prisma.workspaceMailState.create({
    data: {
      workspaceId: 'w',
      revision: 1,
      claimId: 'wake',
      claimRevision: 1,
      claimedAt: new Date(),
    },
  });
  const providerCalls = [];
  const members = [
    { kind: 'mail', id: 'wake', revision: 1 },
    { kind: 'pr', id: 'pr', revision: delivery.attempt },
    { kind: 'human', id: 'user', revision: 0 },
  ];
  await db.prisma.$transaction(async (tx) => {
    await tx.promptAuthority.create({
      data: {
        sessionId: 'main',
        generation: 'current',
        attempts: {
          create: {
            id: 'call',
            mode: 'turn',
            generation: 'current',
            digest: 'body',
            settings: {},
            binding: {},
            runtimeId: 'runtime',
            members,
          },
        },
      },
    });
    expect(await workspacePrDeliveryAccessor.bindAttempt(tx, delivery, 'other')).toBe(false);
    expect(await workspacePrDeliveryAccessor.bindAttempt(tx, delivery, 'call')).toBe(true);
    expect(await mail.bindAttempt(tx, wake, 'call')).toBe(true);
  });
  providerCalls.push(members);
  // Neither lease expiry, a busy error nor missing history proves non-invocation.
  expect(await workspacePrDeliveryAccessor.deferBusy('pr')).toEqual({ count: 0 });
  expect(await workspacePrDeliveryAccessor.settleDelivery({ ...delivery, result: 'retry' })).toBe(
    false
  );
  expect(await workspacePrDeliveryAccessor.recoverClaim('pr', false)).toMatchObject({ count: 0 });
  expect(await mail.claimWake({ workspaceId: 'w' })).toBeNull();
  await db.prisma.promptAttempt.update({
    where: { sessionId_id: { sessionId: 'main', id: 'call' } },
    data: { outcome: 'received' },
  });
  expect(await mail.claimWake({ workspaceId: 'w' })).toBeNull();
  expect(
    await db.prisma.workspaceMailState.findUnique({ where: { workspaceId: 'w' } })
  ).toMatchObject({ notifiedRevision: 1, claimId: null });
  // No source acknowledgement was committed. Even an absent history must not replay the call.
  await workspacePrDeliveryAccessor.recoverClaim('pr', false);
  const replay = await workspacePrDeliveryAccessor.claimDelivery(request, batch);
  const replayedMemberIds = replay?.eventIds ?? [];
  if (replay) {
    providerCalls.push(members);
  }
  expect(providerCalls).toHaveLength(1);
  expect(replayedMemberIds).toEqual([]);
  expect(await workspacePrEventAccessor.listPending('w')).toEqual([]);
});
