import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultApplicationDependencies } from '@/backend/app-context';
import { buildWorkspaceSessionSummaries } from '@/backend/lib/session-summaries';
import { workspacePrSnapshotService } from '@/backend/services/workspace';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { redObservation } from '@/shared/pr-monitoring.test-helpers';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { PrismaClient } from '@prisma-gen/client';
import { agentSessionAccessor } from './agent-session.accessor';

const database = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    return database.prisma;
  },
}));

let db: IntegrationDatabase;
const first = { turnId: 'first', sourceHash: 'a'.repeat(64) };
const next = { turnId: 'next', sourceHash: 'b'.repeat(64) };
const action = {
  kind: 'decision' as const,
  text: 'Approve the patch?',
  sourceMessageId: 'final-message',
  timestamp: '2026-12-14T10:01:00.000Z',
};
beforeAll(async () => {
  db = await createIntegrationDatabase();
  database.prisma = db.prisma;
  await db.prisma.project.create({
    data: { id: 'p', name: 'P', slug: 'p', repoPath: '/tmp/p', worktreeBasePath: '/tmp/worktrees' },
  });
}, 30_000);
beforeEach(async () => {
  await db.prisma.workspace.deleteMany();
  await db.prisma.workspace.create({
    data: {
      id: 'w',
      projectId: 'p',
      name: 'W',
      status: 'READY',
      agentSessions: {
        create: ['one', 'two'].map((id) => ({
          id,
          workflow: 'followup',
          provider: 'CODEX' as const,
        })),
      },
      prMonitoring: { create: { enabled: false } },
      prs: { create: { id: 'pr', url: redObservation.url, state: 'OPEN' } },
    },
  });
});
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

it('checks both source and turn without changing session order or retaining excerpts', async () => {
  const { reserveAction, acceptAction, invalidateAction } = agentSessionAccessor;
  const previous = await agentSessionAccessor.findById('one');
  await reserveAction('one', first);
  await reserveAction('two', first);
  await reserveAction('one', next);
  expect(await acceptAction('one', first, action)).toBe(false);
  expect(await acceptAction('one', { ...next, sourceHash: first.sourceHash }, action)).toBe(false);
  expect(await acceptAction('one', { ...next, turnId: first.turnId }, action)).toBe(false);
  const extra = { ...action, evidence: 'private excerpt' };
  expect(await acceptAction('one', next, extra)).toBe(true);
  expect(await acceptAction('one', next, action)).toBe(false);
  expect(await acceptAction('two', first, action)).toBe(true);
  const row = await agentSessionAccessor.findById('one');
  expect(row?.inferredAction).toEqual(action);
  expect(row?.updatedAt).toEqual(previous?.updatedAt);
  expect(await invalidateAction('one', next.sourceHash)).toBe(false);
  expect(await invalidateAction('one', first.sourceHash)).toBe(true);
  expect(await acceptAction('one', next, action)).toBe(false);
  const summaries = buildWorkspaceSessionSummaries(
    await agentSessionAccessor.findByWorkspaceId('w'),
    () => ({
      phase: 'idle',
      activity: 'IDLE',
      processState: 'alive',
      updatedAt: action.timestamp,
    }),
    new Map()
  );
  expect(summaries.find((s) => s.sessionId === 'one')?.inferredAction).toBeUndefined();
  expect(summaries.find((s) => s.sessionId === 'two')?.inferredAction).toEqual(action);
  expect(await invalidateAction('two')).toBe(true);
  expect(await acceptAction('two', first, action)).toBe(false);
});

it.each(['MERGED', 'CLOSED'] as const)(
  'retires accepted and pending actions on %s even after a new follow-up',
  async (prState) => {
    const { reserveAction, acceptAction } = agentSessionAccessor;
    await reserveAction('one', first);
    await reserveAction('two', first);
    expect(await acceptAction('one', first, action)).toBe(true);
    const observed = await workspacePrSnapshotService.acceptMonitoredObservation({
      target: { workspaceId: 'w', prId: 'pr' },
      expectedPrRevision: 0,
      expectedEventEpoch: 0,
      observation: { ...redObservation, prState },
    });
    expect(observed.applied).toBe(true);
    expect(await reserveAction('two', next)).toBe(false);
    expect((await agentSessionAccessor.findById('one'))?.inferredAction).toBeNull();
    expect(await acceptAction('two', first, action)).toBe(false);
    expect(
      await workspacePrSnapshotService.dismissCompletedPRs('w', new Date(action.timestamp))
    ).toBe(true);
    expect(await acceptAction('two', first, action)).toBe(false);
    await reserveAction('two', next);
    expect(await acceptAction('two', next, action)).toBe(true);
  }
);

it('refreshes subscribers after acceptance and retires the action on submission before dispatch', async () => {
  const { services, lifecycle } = createDefaultApplicationDependencies();
  const { sessionDataService, sessionDomainService, workspaceSnapshotStore } = services;
  vi.spyOn(workspaceSnapshotStore, 'getByWorkspaceId').mockReturnValue(
    unsafeCoerce({ projectId: 'p' })
  );
  const upsert = vi
    .spyOn(workspaceSnapshotStore, 'upsert')
    .mockReturnValue({ accepted: true, changed: true, emitted: true });
  const collector = lifecycle.eventCollector;
  try {
    collector.start();
    await sessionDataService.reserveAction('one', first);
    await sessionDataService.acceptAction('one', first, action);
    await vi.waitFor(() =>
      expect(upsert).toHaveBeenCalledWith(
        'w',
        expect.objectContaining({
          sessionSummaries: expect.arrayContaining([
            expect.objectContaining({ sessionId: 'one', inferredAction: action }),
          ]),
        }),
        expect.stringContaining('inferred_action_changed'),
        expect.any(Number)
      )
    );
    upsert.mockClear();
    sessionDomainService.enqueue('one', {
      id: 'answer',
      text: 'Approved',
      timestamp: action.timestamp,
      settings: {
        selectedModel: null,
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: false,
      },
    });
    await vi.waitFor(() =>
      expect(upsert).toHaveBeenCalledWith(
        'w',
        expect.objectContaining({
          sessionSummaries: expect.arrayContaining([expect.objectContaining({ sessionId: 'one' })]),
        }),
        expect.stringContaining('inferred_action_changed'),
        expect.any(Number)
      )
    );
    expect(JSON.stringify(upsert.mock.calls)).not.toContain(action.text);
    expect((await agentSessionAccessor.findById('one'))?.inferredAction).toBeNull();
    expect(await agentSessionAccessor.acceptAction('one', first, action)).toBe(false);
  } finally {
    collector.stop();
    sessionDomainService.clearSession('one', { permanentlyDeleted: true });
    vi.restoreAllMocks();
  }
});

it.each(['rewrite', 'stop', 'request replacement'] as const)(
  'rejects a late result after %s',
  async (change) => {
    const { services, lifecycle } = createDefaultApplicationDependencies();
    const domain = services.sessionDomainService;
    const collector = lifecycle.eventCollector;
    try {
      collector.start();
      await agentSessionAccessor.reserveAction('two', first);
      if (change === 'rewrite') {
        domain.replaceTranscript('two', []);
      } else if (change === 'stop') {
        domain.clearQueuedWork('two');
      } else {
        const request = {
          requestId: 'old',
          timestamp: action.timestamp,
          toolName: 'AskUserQuestion',
          toolUseId: 'tool',
          input: { delivery: 'async', questions: [{ question: 'Which region?' }] },
          elicitation: 'form' as const,
          planContent: null,
        };
        domain.setPendingInteractiveRequest('two', request);
        domain.setPendingInteractiveRequest('two', { ...request, requestId: 'new' });
        domain.clearPendingInteractiveRequestIfMatches('two', 'old');
        expect(domain.getPendingInteractiveRequest('two')?.requestId).toBe('new');
      }
      expect(await agentSessionAccessor.acceptAction('two', first, action)).toBe(false);
    } finally {
      collector.stop();
      domain.clearSession('two', { permanentlyDeleted: true });
    }
  }
);
