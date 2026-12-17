import { beforeEach, expect, it, vi } from 'vitest';
import { sessionAuthority } from '@/backend/services/session/resources/human-prompt.accessor';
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
