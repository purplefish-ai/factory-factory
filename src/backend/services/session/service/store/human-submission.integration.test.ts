import { beforeEach, expect, it, vi } from 'vitest';
import {
  sessionAuthority,
  admit,
  arm,
  observe,
  revoke,
  promptTransaction,
  cancelPrompt,
  resolveAttempt,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { activePromptAttempts, isPromptAttemptActive } from './human-attempt-activity';
import {
  assertPromptAuthority,
  decidePrompt,
  promptStatus,
  stopPrompts,
} from './human-prompt-decisions';
import { submitHuman, projectQueue } from './human-submission.service';
import { SessionDomainService } from './session-domain.service';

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
          agentSessions: { create: { id: sessionId, workflow: 'followup', provider: 'CODEX' } },
        },
      },
    },
  });
});

it('publishes no acceptance while follow-up can roll back', async () => {
  const domain = new SessionDomainService();
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  const input = { message, sessionId, generation };
  const stage = vi.fn(async () => {
    expect(domain.getQueueSnapshot(sessionId)).toEqual([]);
    throw new Error('rollback');
  });
  await expect(submitHuman(input, domain, stage)).rejects.toThrow('rollback');
  expect(await db.prisma.humanSubmission.count()).toBe(0);
  const publish = vi.fn(async () => {
    throw new Error('offline');
  });
  const followUp = vi.fn(async () => publish);
  await submitHuman(input, domain, followUp);
  domain.clearSession(sessionId);
  await projectQueue(sessionId, domain);
  expect(domain.getQueueSnapshot(sessionId)).toMatchObject([{ id: message.id, attachments }]);
  await submitHuman(input, domain, followUp);
  expect(followUp).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledOnce();
  expect(domain.getQueueSnapshot(sessionId)).toHaveLength(1);
});

it('holds the waiting tail until all human uncertainty is resolved', async () => {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  await db.prisma.$transaction(async (tx) => {
    for (const id of ['turn', 'steer']) {
      await admit(tx, { sessionId, generation, message: { ...message, id } });
      await tx.promptAttempt.create({
        data: {
          id,
          sessionId,
          mode: id === 'turn' ? 'turn' : 'steering',
          generation,
          members: [{ id, kind: 'human', revision: 0 }],
          settings,
          digest: 'hash',
          runtimeId: 'old',
          binding: {},
          // The two calls can share a timestamp. The parent turn still comes first.
          createdAt: new Date(1),
        },
      });
      await tx.humanSubmission.updateMany({
        where: { sessionId, messageId: id },
        data: { attemptId: id, disposition: 'claimed' },
      });
    }
    const row = await tx.humanSubmission.findFirstOrThrow();
    const { sequence: _seq, ...input } = row;
    await tx.humanSubmission.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({
        ...input,
        submitted: input.submitted ?? {},
        desired: input.desired ?? {},
        binding: input.binding ?? {},
        messageId: String(i),
        position: i + 3,
        attemptId: null,
        disposition: 'queued',
      })),
    });
  });
  const decision = (id: string) =>
    promptTransaction((tx) =>
      resolveAttempt(tx, { sessionId, id, generation, revision: 0, action: 'resend' })
    );
  expect(
    await promptTransaction((tx) =>
      resolveAttempt(tx, {
        sessionId,
        id: 'turn',
        generation: 'stale',
        revision: 0,
        action: 'continue',
      })
    )
  ).toBe('stale');
  expect(await decision('steer')).toBe('blocked');
  expect(await decision('turn')).toBe('full');
  expect(await cancelPrompt({ sessionId, messageId: '0' }, 0)).toBe('cancelled');
  expect(await decision('turn')).toBe('resolved');
  expect(await decision('turn')).toBe('stale');
  const waiting = await db.prisma.humanSubmission.findMany({
    where: { disposition: 'queued' },
    orderBy: { position: 'asc' },
  });
  expect(waiting[0]).toMatchObject({ replaces: 'turn', groupId: 'turn' });
  expect(waiting).toHaveLength(100);
  await promptTransaction((tx) => revoke(tx, sessionId, 'stop'));
  expect(await promptTransaction((tx) => admit(tx, { sessionId, generation, message }))).toBe(
    'stale'
  );
  expect(await db.prisma.humanSubmission.count({ where: { disposition: 'queued' } })).toBe(0);
  expect(
    await db.prisma.humanSubmission.findFirst({ where: { messageId: 'steer' } })
  ).toMatchObject({ disposition: 'claimed' });
});

const source = {
  version: 1,
  provider: 'CODEX',
  providerSessionId: 'conversation',
  runtimeIncarnationId: 'runtime',
  lifecycleGeneration: 1,
} as const;

async function claimMessages(ids: string[], mode: 'turn' | 'steering' = 'turn') {
  await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { providerSessionId: source.providerSessionId },
  });
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  return promptTransaction(async (tx) => {
    for (const id of ids) {
      await admit(tx, { generation, sessionId, message: { ...message, id } });
    }
    const attemptId = await arm(
      tx,
      {
        sessionId,
        generation,
        mode,
        settings,
        source,
        digest: 'digest',
        members: ids.map((id) => ({ id, kind: 'human', revision: 0 })),
      },
      isPromptAttemptActive
    );
    expect(attemptId).toBeTruthy();
    return attemptId!;
  });
}

it('closes only live calls after a confirmed stop, retaining late evidence without replay', async () => {
  const turn = await claimMessages(['first', 'second']);
  activePromptAttempts.add(turn);
  try {
    const steer = await claimMessages(['steer'], 'steering');
    activePromptAttempts.add(steer);
    try {
      const finish = await stopPrompts(sessionId, 'stop');
      // The turn loses its connection during teardown. The steering RPC hangs.
      activePromptAttempts.delete(turn);
      expect(await promptStatus({ sessionId, messageIds: [] })).toMatchObject({
        hold: 'stop',
        attempts: [],
      });
      await finish();
      expect(isPromptAttemptActive(steer)).toBe(false);
      expect(await promptStatus({ sessionId, messageIds: [] })).toMatchObject({
        hold: null,
        attempts: [],
      });
      expect(
        await db.prisma.promptAttempt.count({ where: { decision: 'stop', outcome: 'unknown' } })
      ).toBe(2);
      expect(await db.prisma.humanSubmission.count({ where: { disposition: 'closed' } })).toBe(3);
      const next = await claimMessages(['next']);
      await observe(turn, { sessionId, source, kind: 'COMPLETED' });
      expect(await db.prisma.promptAttempt.findFirst({ where: { id: turn } })).toMatchObject({
        outcome: 'received',
        decision: 'stop',
      });
      expect(
        await db.prisma.humanSubmission.findMany({ where: { disposition: 'claimed' } })
      ).toMatchObject([{ attemptId: next, messageId: 'next' }]);
      expect(await db.prisma.humanSubmission.count()).toBe(4);
    } finally {
      activePromptAttempts.delete(steer);
    }
  } finally {
    activePromptAttempts.delete(turn);
  }
});

it.each(['earlier crash', 'failed stop', 'terminal receipt'] as const)(
  'preserves the original delivery state on %s',
  async (scenario) => {
    const id = await claimMessages(['first']);
    if (scenario !== 'earlier crash') {
      activePromptAttempts.add(id);
    }
    try {
      const finish = await stopPrompts(sessionId, 'stop');
      activePromptAttempts.delete(id);
      if (scenario === 'terminal receipt') {
        await observe(id, { sessionId, source, kind: 'CANCELLED' });
      }
      await finish(scenario !== 'failed stop');
      const status = await promptStatus({ sessionId, messageIds: ['first'] });
      expect(status.hold).toBe(scenario === 'failed stop' ? 'interrupted-stop' : null);
      if (scenario === 'terminal receipt') {
        expect(status.attempts).toEqual([]);
        expect(status.submissions).toMatchObject([{ disposition: 'settled' }]);
      } else {
        expect(status.attempts).toMatchObject([{ id, canResolve: scenario === 'earlier crash' }]);
        expect(status.submissions).toMatchObject([{ disposition: 'claimed' }]);
      }
    } finally {
      activePromptAttempts.delete(id);
    }
  }
);

it('finishes an interrupted stop only after explicit review and runtime quiescence', async () => {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  await promptTransaction((tx) => admit(tx, { sessionId, message, generation }));
  await promptTransaction((tx) => revoke(tx, sessionId, 'stop'));
  const status = await promptStatus({ sessionId, messageIds: [message.id] });
  expect(status.hold).toBe('interrupted-stop');
  const input = { sessionId, generation: status.generation, revision: status.revision };
  const ports = {
    acpRuntimeManager: {
      isSessionRunning: () => false,
      getBrowseClient: () => undefined,
      stopAndQuiesce: async () => undefined,
      ensureExclusiveRuntime: vi.fn(async () => 'available' as const),
    },
    sessionDispatchService: { tryDispatchNextMessage: vi.fn(async () => undefined) },
  };
  await expect(
    decidePrompt(
      {
        ...ports,
        acpRuntimeManager: {
          ...ports.acpRuntimeManager,
          ensureExclusiveRuntime: async () => 'unverified' as const,
        },
      },
      input
    )
  ).resolves.toBe('blocked');
  await expect(decidePrompt(ports, { ...input, generation })).resolves.toBe('stale');
  expect((await sessionAuthority(db.prisma, sessionId)).hold).toBe('stop');
  await expect(decidePrompt(ports, input)).resolves.toBe('resolved');
  expect(await db.prisma.humanSubmission.findFirst()).toMatchObject({ disposition: 'cancelled' });
  expect(await db.prisma.humanSubmission.count({ where: { disposition: 'queued' } })).toBe(0);
  expect(
    await promptTransaction((tx) =>
      admit(tx, { sessionId, message: { ...message, id: 'new' }, generation: input.generation })
    )
  ).toBe('inserted');
});

it.each(['stop', 'archive', 'delete'] as const)(
  'persists %s before acknowledging it',
  async (reason) => {
    const { generation } = await sessionAuthority(db.prisma, sessionId);
    await promptTransaction((tx) => admit(tx, { sessionId, message, generation }));
    const finish = await stopPrompts(sessionId, reason);
    const current = await promptStatus({ sessionId, messageIds: [message.id] });
    expect(current.hold).toBe(reason);
    expect(current.generation).not.toBe(generation);
    await finish();
    const authority = await sessionAuthority(db.prisma, sessionId);
    expect(authority.hold).toBe(reason === 'stop' ? null : reason);
    expect(
      await promptTransaction((tx) =>
        admit(tx, { sessionId, message: { ...message, id: 'stale' }, generation })
      )
    ).toBe('stale');
    if (reason === 'delete') {
      await db.prisma.agentSession.delete({ where: { id: sessionId } });
      expect(await db.prisma.humanSubmission.count()).toBe(0);
      expect(await db.prisma.promptAuthority.count()).toBe(0);
    } else {
      expect(await db.prisma.humanSubmission.findFirst()).toMatchObject({
        disposition: reason === 'stop' ? 'cancelled' : 'queued',
      });
    }
  }
);

it('does not allow a stale finish to clear a newer user stop', async () => {
  const older = await stopPrompts(sessionId, 'stop');
  const newer = await stopPrompts(sessionId, 'stop');
  await older();
  expect((await promptStatus({ sessionId, messageIds: [] })).hold).toBe('stop');
  await newer(false);
  expect((await promptStatus({ sessionId, messageIds: [] })).hold).toBe('interrupted-stop');
});

it('keeps an explicit steering resend ahead of messages it overtook', async () => {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  await promptTransaction(async (tx) => {
    for (const id of ['waiting', 'steer']) {
      await admit(tx, { sessionId, generation, message: { ...message, id } });
    }
    await tx.promptAttempt.create({
      data: {
        id: 'inject',
        sessionId,
        mode: 'steering',
        generation,
        members: [{ id: 'steer', kind: 'human', revision: 0 }],
        settings,
        digest: 'hash',
        runtimeId: 'old',
        binding: {},
      },
    });
    await tx.humanSubmission.updateMany({
      where: { sessionId, messageId: 'steer' },
      data: { attemptId: 'inject', disposition: 'claimed' },
    });
    expect(
      await resolveAttempt(tx, {
        sessionId,
        id: 'inject',
        generation,
        revision: 0,
        action: 'resend',
      })
    ).toBe('resolved');
  });
  expect(
    await db.prisma.humanSubmission.findMany({
      where: { sessionId, disposition: 'queued' },
      orderBy: { position: 'asc' },
    })
  ).toMatchObject([{ replaces: 'steer' }, { messageId: 'waiting' }]);
});

it('finds an accepted replacement even when only the missing original ID survived', async () => {
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  await promptTransaction((tx) =>
    admit(tx, { sessionId, generation, message, replaces: 'missing' })
  );
  expect((await promptStatus({ sessionId, messageIds: ['missing'] })).submissions).toMatchObject([
    { messageId: message.id, replaces: 'missing' },
  ]);
});

it('clears a failed stop token, fences old sends and allows a fresh stop', async () => {
  const finish = await stopPrompts(sessionId, 'stop');
  await finish(false);
  const { generation } = await sessionAuthority(db.prisma, sessionId);
  await db.prisma.$executeRawUnsafe(
    "CREATE TRIGGER fail_stop BEFORE UPDATE ON PromptAuthority BEGIN SELECT RAISE(ABORT,'stop failed'); END"
  );
  try {
    await expect(stopPrompts(sessionId, 'stop')).rejects.toThrow();
    expect((await promptStatus({ sessionId, messageIds: [] })).hold).toBe('interrupted-stop');
    expect(() => assertPromptAuthority(sessionId, generation)).toThrow();
  } finally {
    await db.prisma.$executeRawUnsafe('DROP TRIGGER fail_stop');
  }
  await (
    await stopPrompts(sessionId, 'stop')
  )();
  const current = await sessionAuthority(db.prisma, sessionId);
  expect(() => assertPromptAuthority(sessionId, current.generation)).not.toThrow();
});
