import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import type { PrismaClient, WorkspaceStatus } from '@prisma-gen/client';
import { agentSessionAccessor } from './agent-session.accessor';

const database = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    return database.prisma;
  },
}));

let db: IntegrationDatabase;
beforeAll(async () => {
  db = await createIntegrationDatabase();
  database.prisma = db.prisma;
  await db.prisma.project.create({
    data: { id: 'p', name: 'P', slug: 'p', repoPath: '/tmp/p', worktreeBasePath: '/tmp/w' },
  });
}, 30_000);
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

function createWorkspace(id: string, status: WorkspaceStatus) {
  return db.prisma.workspace.create({
    data: { id, projectId: 'p', name: id, status, worktreePath: `/tmp/w/${id}` },
  });
}

function createSession(
  workspaceId: string,
  data: {
    status: 'IDLE' | 'RUNNING' | 'COMPLETED' | 'FAILED';
    workflow?: string;
    providerSessionId?: string;
    providerProcessPid?: number;
  }
) {
  return db.prisma.agentSession.create({
    data: { workspaceId, workflow: 'user', provider: 'CLAUDE', ...data },
  });
}

it('counts the session slots the limit counts, with or without a process', async () => {
  await expect(agentSessionAccessor.findBusiestWorkspaceSlots()).resolves.toBeNull();

  await createWorkspace('busy', 'READY');
  // One session has a process; the two idle ones are open chats without one.
  await createSession('busy', { status: 'RUNNING', providerProcessPid: 101 });
  await createSession('busy', { status: 'IDLE' });
  await createSession('busy', { status: 'IDLE', providerSessionId: 'stopped' });
  // A review not yet started (no or empty provider ID) holds its slot; a finished one does not.
  await createSession('busy', { status: 'IDLE', workflow: ADVERSARIAL_REVIEW_WORKFLOW });
  await createSession('busy', {
    status: 'IDLE',
    workflow: ADVERSARIAL_REVIEW_WORKFLOW,
    providerSessionId: '',
  });
  await createSession('busy', {
    status: 'IDLE',
    workflow: ADVERSARIAL_REVIEW_WORKFLOW,
    providerSessionId: 'finished-review',
  });
  await createSession('busy', { status: 'COMPLETED' });
  await createSession('busy', { status: 'FAILED' });

  await createWorkspace('quiet', 'READY');
  await createSession('quiet', { status: 'IDLE' });

  // Archived workspaces keep their stopped chats but take no new ones.
  await createWorkspace('archived', 'ARCHIVED');
  for (let i = 0; i < 6; i++) {
    await createSession('archived', { status: 'IDLE' });
  }

  await expect(agentSessionAccessor.findBusiestWorkspaceSlots()).resolves.toEqual({
    workspaceId: 'busy',
    slotCount: 5,
  });

  // The limit check agrees: five slots are taken, so a limit of five is full.
  const newSession = {
    workspaceId: 'busy',
    workflow: 'user',
    provider: 'CLAUDE',
    model: 'opus',
  } as const;
  await expect(
    agentSessionAccessor.createWithinWorkspaceLimit({ ...newSession, maxSessions: 5 })
  ).resolves.toEqual({ outcome: 'limit_reached' });
  await expect(
    agentSessionAccessor.createWithinWorkspaceLimit({ ...newSession, maxSessions: 6 })
  ).resolves.toMatchObject({ outcome: 'created' });
  await expect(agentSessionAccessor.findBusiestWorkspaceSlots()).resolves.toEqual({
    workspaceId: 'busy',
    slotCount: 6,
  });
});

it('names the same busiest workspace on every read when two hold as many slots', async () => {
  // Created out of ID order, so insertion order can't pick the winner.
  await createWorkspace('tie-b', 'READY');
  await createWorkspace('tie-a', 'READY');
  for (const workspaceId of ['tie-b', 'tie-a']) {
    for (let i = 0; i < 7; i++) {
      await createSession(workspaceId, { status: 'IDLE' });
    }
  }

  await expect(agentSessionAccessor.findBusiestWorkspaceSlots()).resolves.toEqual({
    workspaceId: 'tie-a',
    slotCount: 7,
  });
});

it('reserves one history tab for concurrent openings and reuses it at capacity', async () => {
  const workspace = await createWorkspace('provider-history', 'READY');
  const input = {
    workspaceId: workspace.id,
    providerProjectPath: '/tmp/w/provider-history',
    providerSessionId: 'native-thread',
    provider: 'CLAUDE',
    model: 'sonnet',
    workflow: 'followup',
    maxSessions: 1,
  } as const;

  const [first, second] = await Promise.all([
    agentSessionAccessor.acquireProviderHistorySession(input),
    agentSessionAccessor.acquireProviderHistorySession(input),
  ]);

  expect(first).toMatchObject({ outcome: 'created' });
  expect(second).toEqual({ outcome: 'attachment_busy' });
  if (!('session' in first)) {
    throw new Error('Expected a durable session reservation');
  }
  await expect(
    agentSessionAccessor.findByWorkspaceId(workspace.id, { hidePendingProviderHistory: true })
  ).resolves.toEqual([]);
  await expect(
    agentSessionAccessor.acquireProviderHistorySession({ ...input, providerSessionId: 'another' })
  ).resolves.toEqual({ outcome: 'limit_reached' });
  await expect(
    agentSessionAccessor.acquireProviderHistorySession({
      ...input,
      providerProjectPath: '/tmp/elsewhere',
    })
  ).resolves.toEqual({ outcome: 'workspace_unavailable' });
  await expect(
    agentSessionAccessor.completeProviderHistorySession(
      { ...first.session, providerSessionId: 'other-thread' },
      () => undefined
    )
  ).rejects.toThrow('changed during startup');
  let ownershipChecks = 0;
  await expect(
    agentSessionAccessor.completeProviderHistorySession(first.session, () => {
      if (++ownershipChecks === 3) {
        throw new Error('Startup was cancelled');
      }
    })
  ).rejects.toThrow('Startup was cancelled');
  await expect(
    agentSessionAccessor.findByWorkspaceId(workspace.id, { hidePendingProviderHistory: true })
  ).resolves.toEqual([]);
  await expect(
    agentSessionAccessor.completeProviderHistorySession(first.session, () => undefined)
  ).resolves.toBeUndefined();
  await expect(
    agentSessionAccessor.findByWorkspaceId(workspace.id, { hidePendingProviderHistory: true })
  ).resolves.toMatchObject([{ id: first.session.id, workflow: 'followup' }]);
  await expect(agentSessionAccessor.acquireProviderHistorySession(input)).resolves.toMatchObject({
    outcome: 'existing',
    session: { id: first.session.id },
  });
  await expect(agentSessionAccessor.rollbackProviderHistorySession(first.session.id)).resolves.toBe(
    false
  );
});

it('replaces a released attachment only after reacquiring capacity without losing rollback metadata', async () => {
  const workspace = await createWorkspace('provider-history-rollback', 'READY');
  const input = {
    workspaceId: workspace.id,
    providerProjectPath: '/tmp/w/provider-history-rollback',
    providerSessionId: 'native-thread',
    provider: 'CLAUDE',
    model: 'sonnet',
    workflow: 'followup',
    name: 'Force rollback failure',
    maxSessions: 1,
  } as const;
  const first = await agentSessionAccessor.acquireProviderHistorySession(input);
  if (first.outcome !== 'created') {
    throw new Error('Expected a fresh session reservation');
  }
  await agentSessionAccessor.update(first.session.id, {
    providerMetadata: { providerHistoryAttachOwnerPid: process.pid, snapshot: { model: 'opus' } },
  });
  await db.prisma.$executeRaw`
    CREATE TRIGGER preserve_history_on_test_rollback BEFORE DELETE ON AgentSession
    WHEN OLD.name = 'Force rollback failure'
    BEGIN SELECT RAISE(FAIL, 'test rollback delete is unavailable'); END
  `;
  try {
    await expect(
      agentSessionAccessor.rollbackProviderHistorySession(first.session.id)
    ).resolves.toBe(false);
  } finally {
    await db.prisma.$executeRaw`DROP TRIGGER preserve_history_on_test_rollback`;
  }
  expect(await agentSessionAccessor.findById(first.session.id)).toMatchObject({
    status: 'FAILED',
    providerMetadata: {
      snapshot: { model: 'opus' },
      rollbackReason: 'startup_failed_after_create',
    },
  });
  const blocker = await createSession(workspace.id, { status: 'IDLE' });
  await expect(agentSessionAccessor.acquireProviderHistorySession(input)).resolves.toEqual({
    outcome: 'limit_reached',
  });
  await agentSessionAccessor.delete(blocker.id);
  const retry = await agentSessionAccessor.acquireProviderHistorySession(input);
  if (retry.outcome !== 'created') {
    throw new Error('Expected a new reservation after freeing the slot');
  }
  expect(retry.session.id).not.toBe(first.session.id);
  expect(retry.retiredSessionId).toBe(first.session.id);
  await expect(agentSessionAccessor.rollbackProviderHistorySession(first.session.id)).resolves.toBe(
    false
  );
  await expect(
    agentSessionAccessor.completeProviderHistorySession(first.session, () => undefined)
  ).rejects.toThrow('changed during startup');
  await expect(
    agentSessionAccessor.completeProviderHistorySession(retry.session, () => undefined)
  ).resolves.toBeUndefined();
});

it.each([undefined, 'invalid', 2_147_483_647] as const)(
  'releases a stale reservation with owner %s when a different session needs its slot',
  async (ownerPid) => {
    const workspaceId = `abandoned-history-${ownerPid ?? 'legacy'}`;
    await createWorkspace(workspaceId, 'READY');
    const saved = await agentSessionAccessor.acquireProviderHistorySession({
      workspaceId,
      providerProjectPath: `/tmp/w/${workspaceId}`,
      providerSessionId: 'abandoned-thread',
      provider: 'CLAUDE',
      model: 'sonnet',
      workflow: 'followup',
      maxSessions: 1,
    });
    if (saved.outcome !== 'created') {
      throw new Error('Expected a fresh reservation');
    }
    await agentSessionAccessor.update(saved.session.id, {
      providerProcessPid: 321,
      providerMetadata: {
        ...(ownerPid !== undefined ? { providerHistoryAttachOwnerPid: ownerPid } : {}),
        retained: { model: 'opus' },
      },
    });
    await expect(
      agentSessionAccessor.createWithinWorkspaceLimit({
        workspaceId,
        provider: 'CLAUDE',
        model: 'sonnet',
        workflow: 'user',
        maxSessions: 1,
      })
    ).resolves.toMatchObject({ outcome: 'created' });
    expect(await agentSessionAccessor.findById(saved.session.id)).toMatchObject({
      workflow: 'provider-history-pending',
      status: 'FAILED',
      providerProcessPid: 321,
      providerMetadata: { retained: { model: 'opus' } },
    });
  }
);
