import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { workspaceDataService } from '@/backend/services/workspace';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { agentSessionAccessor } from './agent-session.accessor';
import { admitInitial } from './human-prompt.accessor';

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
  id: 'initial-workspace-w',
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
          creationMetadata: {
            initialInstruction: { state: 'pending' },
            initialPrompt: 'test',
            initialAttachments: attachments,
          },
          agentSessions: { create: { id: sessionId, workflow: 'followup', provider: 'CODEX' } },
        },
      },
    },
  });
});

const originalText = 'original issue';
function bind(text = originalText, target = sessionId) {
  return workspaceDataService.bindInitialInstruction('w', target, (tx) =>
    admitInitial(tx, { sessionId: target, workspaceId: 'w', message: { ...message, text } })
  );
}

it('retries setup after a changed issue without creating a second prompt', async () => {
  await bind();
  await db.prisma.workspace.update({
    where: { id: 'w' },
    data: { githubIssueUrl: 'https://github.com/new/repo/issues/123' },
  });
  await bind('changed issue');
  const admissions = (await db.prisma.humanSubmission.findMany()).map((row) =>
    z.object({ text: z.string(), attachments: z.array(z.unknown()) }).parse(row.submitted)
  );
  expect(admissions).toHaveLength(1);
  expect(admissions[0]!.text).toBe(originalText);
  expect(admissions[0]!.attachments).toEqual(attachments);
  const workspace = await db.prisma.workspace.findUniqueOrThrow({ where: { id: 'w' } });
  expect(workspace.creationMetadata).not.toHaveProperty('initialAttachments');
});

// The retain_initial_instruction SQLite trigger preserves the final outcome after deletion.
it.each(['cancelled', 'settled'])(
  'keeps a %s instruction bound after session replacement',
  async (disposition) => {
    await bind();
    await db.prisma.humanSubmission.updateMany({ data: { disposition } });
    await bind();
    await db.prisma.agentSession.delete({ where: { id: sessionId } });
    await db.prisma.agentSession.create({
      data: {
        id: 'replacement',
        workspaceId: 'w',
        provider: 'CODEX' as const,
        model: 'model',
        workflow: 'followup',
      },
    });
    await bind('changed', 'replacement');
    expect(await db.prisma.humanSubmission.count()).toBe(0);
    const workspace = await db.prisma.workspace.findUniqueOrThrow({ where: { id: 'w' } });
    expect(workspace.creationMetadata).toMatchObject({
      initialInstruction: { state: 'admitted', messageId: message.id, sessionId, disposition },
    });
  }
);

it('retains legacy text for review without admitting it', async () => {
  await db.prisma.workspace.update({
    where: { id: 'w' },
    data: { creationMetadata: { initialPrompt: 'legacy' } },
  });
  await bind();
  expect(await db.prisma.humanSubmission.count()).toBe(0);
});

it('creates a session and prompt atomically without a browser', async () => {
  const input = {
    workspaceId: 'w',
    provider: 'CODEX' as const,
    model: 'model',
    workflow: 'followup',
    maxSessions: 5,
    initialMessage: 'new task',
  };
  const created = await agentSessionAccessor.createWithinWorkspaceLimit(input);
  if (created.outcome !== 'created') {
    throw new Error('Expected session');
  }
  expect(await db.prisma.humanSubmission.findFirstOrThrow()).toMatchObject({
    sessionId: created.session.id,
    messageId: `initial-session-${created.session.id}`,
    submitted: { text: 'new task' },
  });
  await db.prisma.workspace.update({ where: { id: 'w' }, data: { status: 'ARCHIVED' } });
  await expect(agentSessionAccessor.createWithinWorkspaceLimit(input)).rejects.toThrow();
  expect(await db.prisma.agentSession.count()).toBe(2);
});

it('retains pending input when a binding transaction fails and excludes event-owned sessions', async () => {
  await db.prisma.agentSession.update({
    where: { id: sessionId },
    data: { workflow: 'event-agent' },
  });
  await expect(bind()).rejects.toThrow('Invalid initial instruction owner');
  expect(await db.prisma.humanSubmission.count()).toBe(0);
  const row = await db.prisma.workspace.findUniqueOrThrow({ where: { id: 'w' } });
  expect(row.creationMetadata).toMatchObject({
    initialInstruction: { state: 'pending' },
    initialAttachments: attachments,
  });
});

it('deduplicates a retried first prompt before checking session capacity', async () => {
  const request = {
    workspaceId: 'w',
    provider: 'CODEX' as const,
    model: 'model',
    workflow: 'followup',
    maxSessions: 2,
    initialMessage: 'Start',
    initialRequest: { id: 'd479b366-092b-43c9-b673-04e06e1b623b', digest: 'ab'.repeat(32) },
  };
  const results = await Promise.all(
    [request, request].map((input) => agentSessionAccessor.createWithinWorkspaceLimit(input))
  );
  expect(results[0]?.outcome).toBe('created');
  expect(results[1]).toMatchObject({ ...results[0], duplicate: true });
  expect(await db.prisma.humanSubmission.count()).toBe(1);
  expect(await db.prisma.agentSession.count()).toBe(2);
  const prior = await db.prisma.humanSubmission.findFirstOrThrow();
  await db.prisma.humanSubmission.update({
    where: { sequence: prior.sequence },
    data: { disposition: 'cancelled' },
  });
  await db.prisma.agentSession.update({
    where: { id: prior.sessionId },
    data: { model: 'edited' },
  });
  await expect(agentSessionAccessor.createWithinWorkspaceLimit(request)).resolves.toMatchObject({
    duplicate: true,
    session: { id: prior.sessionId, model: 'edited' },
  });
  expect(await db.prisma.humanSubmission.findFirstOrThrow()).toMatchObject({
    disposition: 'cancelled',
  });
  await expect(
    agentSessionAccessor.createWithinWorkspaceLimit({
      ...request,
      initialMessage: 'Changed',
      initialRequest: { ...request.initialRequest, digest: 'cd'.repeat(32) },
    })
  ).rejects.toThrow(/conflict/i);
  await db.prisma.agentSession.delete({ where: { id: prior.sessionId } });
  await agentSessionAccessor.createWithinWorkspaceLimit(request);
  const next = await db.prisma.humanSubmission.findFirstOrThrow();
  expect(next.sessionId).not.toEqual(prior.sessionId);
  expect(next.messageId).not.toEqual(prior.messageId);
});
