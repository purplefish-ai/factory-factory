import { beforeEach, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { admit, readSubmission, sessionAuthority } from './human-prompt.accessor';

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
