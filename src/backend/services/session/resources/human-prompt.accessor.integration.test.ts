import { beforeEach, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import {
  arm,
  revoke,
  cancelPrompt,
  recordPreparationFailure,
  observe,
  type PreparedCall,
  admit,
  readSubmission,
  sessionAuthority,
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
        await expect(observe(id!, { sessionId, source, kind: 'COMPLETED' })).rejects.toThrow();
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
