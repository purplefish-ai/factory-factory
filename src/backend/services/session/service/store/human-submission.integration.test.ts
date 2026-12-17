import { beforeEach, expect, it, vi } from 'vitest';
import {
  sessionAuthority,
  admit,
  revoke,
  promptTransaction,
  cancelPrompt,
  resolveAttempt,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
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
          createdAt: new Date(id === 'turn' ? 1 : 2),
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
