import { beforeEach, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { promptRecoverySchema } from '@/shared/schemas/prompt-recovery.schema';
import { agentSessionAccessor as sessions } from './agent-session.accessor';
import {
  exportPrompts,
  restorePrompts,
  resumeAuthority,
  requiresExistingConversation,
  arm,
  revoke,
  cancelPrompt,
  recordPreparationFailure,
  observe,
  type PreparedCall,
  admit,
  readSubmission,
  sessionAuthority,
  checkReplacement,
  deferDelivery,
  editQueuedPrompts,
  recordConversation,
  resumeDelivery,
} from './human-prompt.accessor';

vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));
const db = useIntegrationDatabase();
const sessionId = 'one';
const attachments = ['hello', 'world'].map((data) => ({
  id: data,
  name: data,
  type: 'text/plain',
  size: 5,
  data,
}));
const settings = {
  selectedModel: null,
  reasoningEffort: null,
  thinkingEnabled: false,
  planModeEnabled: false,
};
const message = {
  id: 'first',
  text: ' test ',
  timestamp: new Date().toISOString(),
  attachments,
  settings,
};
beforeEach(async () => {
  await db.prisma.workspace.deleteMany();
  await db.prisma.project.deleteMany();
  await db.prisma.project.create({
    data: {
      id: 'p',
      name: 'P',
      slug: 'p',
      repoPath: '/tmp/p',
      worktreeBasePath: '/tmp/worktrees',
      workspaces: {
        create: {
          id: 'w',
          name: 'W',
          status: 'READY',
          agentSessions: {
            create: {
              id: sessionId,
              workflow: 'followup',
              provider: 'CODEX',
              providerSessionId: 'sess_conversation',
            },
          },
        },
      },
    },
  });
});

it('deduplicates before capacity and detects changed payloads', async () => {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  const input = { sessionId, generation, message };
  await db.prisma.$transaction(async (tx) => {
    expect(await admit(tx, { ...input, generation: 'old' })).toBe('stale');
    expect(await admit(tx, input)).toBe('inserted');
    for (let i = 1; i < 100; i++) {
      expect(await admit(tx, { ...input, message: { ...message, id: String(i) } })).toBe(
        'inserted'
      );
    }
    expect(
      await admit(tx, {
        ...input,
        generation: 'old',
        message: { ...message, text: 'test', timestamp: new Date().toISOString() },
      })
    ).toBe('duplicate');
    for (const change of [
      { text: 'new' },
      { attachments: [...attachments].reverse() },
      { voiceMode: true },
      { settings: { ...settings, thinkingEnabled: true } },
    ]) {
      expect(await admit(tx, { ...input, message: { ...message, ...change } })).toBe('conflict');
    }
    expect(await admit(tx, { ...input, message: { ...message, id: 'next' } })).toBe('full');
  });
  await db.prisma.$disconnect();
  const row = await readSubmission(db.prisma, { sessionId, messageId: 'first' });
  expect(row?.message.attachments).toEqual(attachments);
  expect(row?.message.text).toBe('test');
});

const source = {
  version: 1,
  provider: 'CODEX',
  providerSessionId: 'conversation',
  runtimeIncarnationId: 'runtime',
  lifecycleGeneration: 1,
} as const;
async function prepare(ids: string[]): Promise<PreparedCall> {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  for (const id of ids) {
    await admit(db.prisma, { sessionId, generation, message: { ...message, id } });
  }
  return {
    sessionId,
    generation,
    source,
    mode: 'turn',
    digest: 'digest',
    conversationId: (_, stored) => stored.replace(/^sess_/, ''),
    settings,
    members: ids.map((id) => ({ kind: 'human', id, revision: 0 })),
  };
}
function claim(call: PreparedCall) {
  return db.prisma.$transaction((tx) => arm(tx, call));
}

it('claims a complete batch once at the last send boundary', async () => {
  const survivor = 'survivor';
  const prepared = await prepare([survivor, 'cancelled']);
  await cancelPrompt({ sessionId, messageId: 'cancelled' }, 0);
  expect(await claim(prepared)).toBeNull();
  const remaining = { ...prepared, members: prepared.members.slice(0, 1) };
  const sentIds: string[][] = [];
  const send = async () => {
    const id = await claim(remaining);
    if (id) {
      sentIds.push(remaining.members.map((member) => member.id));
      await observe(id, { sessionId, source, kind: 'COMPLETED' });
    }
  };
  await Promise.all([send(), send()]);
  const attemptCount = await db.prisma.promptAttempt.count();
  expect(sentIds).toEqual([[survivor]]);
  expect(attemptCount).toBe(1);
  expect((await readSubmission(db.prisma, { sessionId, messageId: survivor }))?.disposition).toBe(
    'settled'
  );
});

it.each(['crash', 'failed outcome write'])(
  'never retries a possible send after %s',
  async (failure) => {
    const call = await prepare(['a', 'b']);
    const id = await claim(call);
    expect(id).toBeTruthy();
    if (failure === 'failed outcome write') {
      await db.prisma.$executeRawUnsafe(
        "CREATE TRIGGER fail_evidence BEFORE UPDATE ON PromptAttempt BEGIN SELECT RAISE(ABORT, 'failed outcome'); END;"
      );
      try {
        await expect(observe(id!, { sessionId, source, kind: 'COMPLETED' })).rejects.toMatchObject({
          code: 'P2003',
          meta: { driverAdapterError: { cause: { originalMessage: 'failed outcome' } } },
        });
      } finally {
        await db.prisma.$executeRawUnsafe('DROP TRIGGER fail_evidence');
      }
    }
    await db.prisma.$disconnect();
    const next = await prepare(['later']);
    const automaticRetries = (await Promise.all([claim(call), claim(next)])).filter(Boolean).length;
    expect(automaticRetries).toBe(0);
    expect(await db.prisma.humanSubmission.count({ where: { disposition: 'claimed' } })).toBe(2);
  }
);

it('checks binding, FIFO order, revisions and retry deadline before sending', async () => {
  const call = await prepare(['a', 'b']);
  expect(await claim({ ...call, source: { ...source, providerSessionId: 'other' } })).toBeNull();
  expect(await claim({ ...call, members: call.members.slice(1) })).toBeNull();
  expect(
    await claim({ ...call, members: call.members.map((m) => ({ ...m, revision: 2 })) })
  ).toBeNull();
  const id = await claim(call);
  await observe(id!, {
    sessionId,
    source: { ...source, runtimeIncarnationId: 'other' },
    kind: 'COMPLETED',
  });
  expect(await db.prisma.humanSubmission.count({ where: { disposition: 'claimed' } })).toBe(2);
  await observe(id!, { sessionId, source, kind: 'unsent', retryAt: new Date(Date.now() + 60_000) });
  expect(await db.prisma.humanSubmission.count({ where: { disposition: 'queued' } })).toBe(2);
  expect(await claim(call)).toBeNull();
});

it('does not resurrect stopped input when proof of non-invocation arrives late', async () => {
  const call = await prepare(['a']);
  const attemptId = await claim(call);
  await db.prisma.$transaction((tx) => revoke(tx, sessionId, 'stop'));
  await observe(attemptId!, { sessionId, source, kind: 'unsent', retryAt: new Date() });
  expect((await readSubmission(db.prisma, { sessionId, messageId: 'a' }))?.disposition).toBe(
    'cancelled'
  );
});

it('records permanent preparation failures and defers transient ones without arming', async () => {
  const call = await prepare(['bad', 'retry']);
  const deadline = new Date(Date.now() + 10_000);
  await recordPreparationFailure({ sessionId, messageId: 'bad' }, 0, null);
  await recordPreparationFailure({ sessionId, messageId: 'retry' }, 0, deadline);
  expect((await readSubmission(db.prisma, { sessionId, messageId: 'bad' }))?.disposition).toBe(
    'rejected'
  );
  expect((await readSubmission(db.prisma, { sessionId, messageId: 'retry' }))?.retryAt).toEqual(
    deadline
  );
  expect(
    await claim({ ...call, members: [{ kind: 'human', id: 'retry', revision: 1 }] })
  ).toBeNull();
  expect(await db.prisma.promptAttempt.count()).toBe(0);
});

it('serializes steer, cancel and ordinary dispatch for one ID', async () => {
  const call = await prepare(['human']);
  const [steer, cancel, send] = await Promise.all([
    claim({ ...call, mode: 'steering' }),
    cancelPrompt({ sessionId, messageId: 'human' }, 0),
    claim(call),
  ]);
  const successfulClaims = [steer, cancel === 'cancelled', send].filter(Boolean).length;
  expect(successfulClaims).toBe(1);
});

it('rolls back the entire selection if the final source lost its claim', async () => {
  const call = await prepare(['human']);
  call.members.push(
    { kind: 'pr', id: 'pr', revision: 1 },
    { kind: 'mail', id: 'mail', revision: 1 }
  );
  call.owners = [{ bindAttempt: async () => true }, { bindAttempt: async () => false }];
  await expect(claim(call)).rejects.toThrow('claim');
  expect(await db.prisma.promptAttempt.count()).toBe(0);
  expect((await readSubmission(db.prisma, { sessionId, messageId: 'human' }))?.disposition).toBe(
    'queued'
  );
});

it.each(['injected', 'promptRequired'] as const)(
  'applies a late %s only to the correct steer',
  async (kind) => {
    const turn = await claim(await prepare(['turn']));
    const selected = await prepare(['queued', 'steer']);
    const steer = { ...selected, mode: 'steering' as const, members: selected.members.slice(1) };
    const attempt = await db.prisma.$transaction((tx) => arm(tx, steer, (id) => id === turn));
    if (!attempt || !turn) {
      throw new Error('Missing claim');
    }
    await observe(attempt, { sessionId, source, kind: 'unknown' });
    await observe(turn, { sessionId, source, kind: 'COMPLETED' });
    expect(await claim({ ...selected, members: selected.members.slice(0, 1) })).toBeNull();
    await observe(attempt, { sessionId, source, kind });
    expect((await readSubmission(db.prisma, { sessionId, messageId: 'steer' }))?.disposition).toBe(
      kind === 'injected' ? 'settled' : 'queued'
    );
    expect(await claim({ ...selected, members: selected.members.slice(0, 1) })).toBeTruthy();
  }
);

it('pins all pre-start input to the first Claude identity and holds it across rollover', async () => {
  await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { provider: 'CLAUDE', providerSessionId: null },
  });
  const call = await prepare(['a', 'b']);
  expect(await requiresExistingConversation(sessionId)).toBe(false);
  const initial = await sessions.update(sessionId, { providerSessionId: 'first' });
  expect(await requiresExistingConversation(sessionId)).toBe(true);
  expect((await sessionAuthority(db.prisma, sessionId)).hold).toBeNull();
  const rows = await db.prisma.humanSubmission.findMany();
  expect(rows.map((row) => row.binding)).toEqual([
    expect.objectContaining({ providerSessionId: 'first' }),
    expect.objectContaining({ providerSessionId: 'first' }),
  ]);
  const first = { ...source, provider: 'CLAUDE' as const, providerSessionId: 'first' };
  const attempt = await claim({ ...call, source: first, members: call.members.slice(0, 1) });
  if (!attempt) {
    throw new Error('The first conversation must be usable');
  }
  await observe(attempt, { sessionId, source: first, kind: 'COMPLETED' });
  expect(
    await sessions.rolloverProviderIdentity(sessionId, {
      previousProviderSessionId: 'first',
      providerSessionId: 'replacement',
      expectedUpdatedAt: initial.updatedAt,
      expectedProviderMetadata: initial.providerMetadata,
      providerMetadata: {},
    })
  ).toBe(1);
  expect(
    await claim({
      ...call,
      members: call.members.slice(1),
      source: { ...source, provider: 'CLAUDE', providerSessionId: 'replacement' },
    })
  ).toBeNull();
  expect((await sessionAuthority(db.prisma, sessionId)).hold).toBe('authority');
});

it('rolls back registration if the queue cannot be pinned', async () => {
  await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { providerSessionId: null },
  });
  await prepare(['waiting']);
  await db.prisma.$executeRawUnsafe(
    "CREATE TRIGGER fail_pin BEFORE UPDATE OF binding ON HumanSubmission BEGIN SELECT RAISE(ABORT, 'failed pin'); END;"
  );
  try {
    await expect(sessions.update(sessionId, { providerSessionId: 'new' })).rejects.toMatchObject({
      code: 'P2003',
      meta: { driverAdapterError: { cause: { originalMessage: 'failed pin' } } },
    });
    expect((await sessions.findById(sessionId))?.providerSessionId).toBeNull();
  } finally {
    await db.prisma.$executeRawUnsafe('DROP TRIGGER fail_pin');
  }
});

it.each(['session', 'account'])(
  'keeps a visible review hold on restored %s drift',
  async (kind) => {
    await prepare(['waiting']);
    const backup = await exportPrompts(db.prisma);
    await db.prisma.promptAuthority.delete({ where: { sessionId } });
    await db.prisma.agentSession.update({
      where: { id: sessionId },
      data:
        kind === 'session'
          ? { providerSessionId: 'wrong' }
          : {
              codexAccount: { create: { label: 'changed', kind: 'NATIVE_DEFAULT' } },
            },
    });
    await db.prisma.$transaction((tx) => restorePrompts(tx, backup, new Set([sessionId])));
    const { generation, revision } = await sessionAuthority(db.prisma, sessionId);
    expect(
      await db.prisma.$transaction((tx) => resumeAuthority(tx, { generation, revision, sessionId }))
    ).toBe('blocked');
    expect((await sessionAuthority(db.prisma, sessionId)).hold).toBeTruthy();
  }
);

it('restores a waiting prompt to the corresponding account under its new local ID', async () => {
  const session = await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { codexAccount: { create: { label: 'mapped', kind: 'NATIVE_DEFAULT' } } },
  });
  await prepare(['waiting']);
  const backup = await exportPrompts(db.prisma);
  for (const submission of backup.sessions[0]!.submissions) {
    submission.binding.codexAccountId = 'exported';
  }
  await db.prisma.promptAuthority.delete({ where: { sessionId } });
  await db.prisma.$transaction((tx) =>
    restorePrompts(tx, backup, new Set([sessionId]), {
      codex: new Map([['exported', session.codexAccountId!]]),
      claude: new Map(),
    })
  );
  const { generation, revision } = await sessionAuthority(db.prisma, sessionId);
  expect(
    await db.prisma.$transaction((tx) => resumeAuthority(tx, { generation, revision, sessionId }))
  ).toBe('resolved');
});

it('rejects unrecognized queue or attempt states in backups', async () => {
  await claim(await prepare(['sent']));
  const backup = await exportPrompts(db.prisma);
  const { attempts, submissions } = backup.sessions[0]!;
  for (const [record, field] of [
    [attempts[0]!, 'mode'],
    [attempts[0]!, 'outcome'],
    [submissions[0]!, 'disposition'],
  ] as const) {
    const saved = { ...record };
    Object.assign(record, { [field]: 'corrupt' });
    expect(promptRecoverySchema.safeParse(backup).success).toBe(false);
    Object.assign(record, saved);
  }
});
it('ignores stale provider evidence after restore removes the original source', async () => {
  const attemptId = await claim(await prepare(['sent']));
  const backup = await exportPrompts(db.prisma);
  await db.prisma.promptAuthority.delete({ where: { sessionId } });
  await db.prisma.$transaction((tx) => restorePrompts(tx, backup, new Set([sessionId])));
  await observe(attemptId!, { sessionId, source, kind: 'COMPLETED' });
  expect(await db.prisma.promptAttempt.findFirst()).toMatchObject({
    outcome: 'unknown',
    runtimeId: 'retired',
  });
});

async function queuedHead() {
  const head = await readSubmission(db.prisma, { sessionId, messageId: 'first' });
  if (!head) {
    throw new Error('Expected a queued message');
  }
  return head.message;
}

it('rebinds an unused conversation once after restart and keeps the queue intact', async () => {
  await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { providerSessionId: null },
  });
  const call = await prepare(['first', 'second']);
  await recordConversation(sessionId, 'sess_conversation');
  const initial = await sessions.update(sessionId, { providerSessionId: 'sess_conversation' });
  const attempt = await claim(call);
  if (!attempt) {
    throw new Error('Expected a claim');
  }
  expect(await checkReplacement(sessionId, 'sess_conversation')).toBeNull();
  await observe(attempt, { sessionId, source, kind: 'unsent', retryAt: new Date() });
  await db.prisma.$disconnect();
  const permission = await checkReplacement(sessionId, 'sess_conversation');
  expect(permission?.reason).toBe('unused');
  const rollover = {
    previousProviderSessionId: 'sess_conversation',
    providerSessionId: 'replacement',
    expectedUpdatedAt: initial.updatedAt,
    expectedProviderMetadata: initial.providerMetadata,
    providerMetadata: {},
    replacementRevision: permission?.revision,
  };
  expect(
    await sessions.rolloverProviderIdentity(sessionId, { ...rollover, replacementRevision: 0 })
  ).toBe(0);
  expect(await sessions.rolloverProviderIdentity(sessionId, rollover)).toBe(1);
  expect(await checkReplacement(sessionId, 'replacement')).toBeNull();
  const rows = await db.prisma.humanSubmission.findMany({ orderBy: { position: 'asc' } });
  expect(rows.map((row) => row.messageId)).toEqual(['first', 'second']);
  for (const row of rows) {
    expect(row).toMatchObject({
      binding: { providerSessionId: 'replacement' },
      revision: 3,
      disposition: 'queued',
      retryAt: null,
    });
  }
  const afterRollover = (revision: number) =>
    claim({
      ...call,
      source: { ...source, providerSessionId: 'replacement' },
      members: call.members.map((m) => ({ ...m, revision })),
    });
  expect(await afterRollover(2)).toBeNull();
  expect(await afterRollover(3)).toBeTruthy();
});

it.each(['startup', 'missing'] as const)(
  'ignores a stale %s failure after a queued edit',
  async (code) => {
    await prepare(['first']);
    const stale = await queuedHead();
    expect(await editQueuedPrompts(sessionId, Date.now() + 1000, { planModeEnabled: true })).toBe(
      true
    );
    const before = await sessionAuthority(db.prisma, sessionId);
    expect(await deferDelivery(sessionId, stale, code)).toBeUndefined();
    expect(await sessionAuthority(db.prisma, sessionId)).toEqual(before);
    expect(await readSubmission(db.prisma, { sessionId, messageId: 'first' })).toMatchObject({
      revision: 1,
      retryAt: null,
      disposition: 'queued',
    });
  }
);

it('retries a gate refusal only at the revision released by that attempt', async () => {
  const call = await prepare(['first']);
  const original = await queuedHead();
  const attemptId = await claim(call);
  const released = await observe(attemptId!, {
    sessionId,
    source,
    kind: 'unsent',
    retryAt: new Date(),
  });
  expect(released).toEqual([{ messageId: 'first', revision: 2, generation: call.generation }]);
  expect(await deferDelivery(sessionId, original, 'delivery')).toBeUndefined();
  const current = await queuedHead();
  expect(current.durable?.revision).toBe(released?.[0]?.revision);
  expect(await deferDelivery(sessionId, current, 'delivery')).toEqual({ delay: 1000, count: 1 });
  await editQueuedPrompts(sessionId, Date.now() + 1000, { planModeEnabled: true });
  expect(await deferDelivery(sessionId, current, 'delivery')).toBeUndefined();
});

it('pauses a missing conversation until a current explicit choice and never moves uncertain work', async () => {
  const call = await prepare(['first']);
  const head = await queuedHead();
  expect(await checkReplacement(sessionId, 'sess_conversation')).toBeNull();
  expect(await deferDelivery(sessionId, head, 'missing')).toEqual({ delay: null, count: 1 });
  const { revision, generation, hold } = await sessionAuthority(db.prisma, sessionId);
  expect(hold).toBe('missing');
  expect(await claim(call)).toBeNull();
  const action = { sessionId, generation, revision, startNew: true };
  expect(await db.prisma.$transaction((tx) => resumeDelivery(tx, { ...action, revision: 0 }))).toBe(
    'stale'
  );
  expect(await db.prisma.$transaction((tx) => resumeDelivery(tx, action))).toBe('resolved');
  expect(await checkReplacement(sessionId, 'sess_conversation')).toEqual({
    reason: 'requested',
    revision: revision + 1,
  });
  const attempt = await claim(call);
  expect(attempt).toBeTruthy();
  expect(await deferDelivery(sessionId, head, 'missing')).toBeUndefined();
  expect(await checkReplacement(sessionId, 'sess_conversation')).toBeNull();
});

it('backs off before a durable pause and reports recovery on receipt', async () => {
  const call = await prepare(['first']);
  const head = await queuedHead();
  for (const delay of [1000, 2000, null]) {
    expect(await deferDelivery(sessionId, head, 'delivery')).toMatchObject({ delay });
    expect(await claim(call)).toBeNull();
  }
  await db.prisma.$disconnect();
  const { revision, generation, hold, deliveryFailure } = await sessionAuthority(
    db.prisma,
    sessionId
  );
  expect(hold).toBe('delivery');
  expect(deliveryFailure).toMatchObject({ count: 3, state: 'paused' });
  const action = { sessionId, generation, revision };
  expect(
    await db.prisma.$transaction((tx) => resumeDelivery(tx, { ...action, startNew: true }))
  ).toBe('blocked');
  expect(await db.prisma.$transaction((tx) => resumeDelivery(tx, action))).toBe('resolved');
  const attempt = await claim(call);
  if (!attempt) {
    throw new Error('Expected a claim');
  }
  await observe(attempt, { sessionId, source, kind: 'COMPLETED' });
  expect((await sessionAuthority(db.prisma, sessionId)).deliveryFailure).toMatchObject({
    state: 'recovered',
  });
});
