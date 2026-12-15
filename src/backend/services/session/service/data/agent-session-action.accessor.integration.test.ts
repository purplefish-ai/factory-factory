import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultApplicationDependencies } from '@/backend/app-context';
import { buildWorkspaceSessionSummaries } from '@/backend/lib/session-summaries';
import { workspaceActionTarget, actionPRReferences } from '@/backend/prompts/workspace-metadata';
import { PR_SNAPSHOT_UPDATED } from '@/backend/services/github';
import { agentSessionAccessor } from '@/backend/services/session/resources/agent-session.accessor';
import { buildTranscriptFromHistory } from '@/backend/services/session/service/store/session-transcript';
import { workspacePrSnapshotService } from '@/backend/services/workspace';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { redObservation } from '@/shared/pr-monitoring.test-helpers';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { PrismaClient } from '@prisma-gen/client';

const database = vi.hoisted(() => ({ prisma: undefined as PrismaClient | undefined }));
vi.mock('@/backend/db', () => ({
  get prisma() {
    return database.prisma;
  },
}));

let db: IntegrationDatabase;
const first = { turnId: 'first', sourceHash: 'a'.repeat(64), sourceMessageId: 'final-message' };
const next = { turnId: 'next', sourceHash: 'b'.repeat(64), sourceMessageId: 'final-message' };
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
      prs: { create: { id: 'pr', url: redObservation.url, number: 1, state: 'OPEN' } },
    },
  });
});
afterAll(async () => {
  await destroyIntegrationDatabase(db);
});

it('checks both source and turn without changing session order or retaining excerpts', async () => {
  const { reserveAction, acceptAction, reconcileAction } = agentSessionAccessor;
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
  expect(await reconcileAction('one', next)).toBe(false);
  expect(await reconcileAction('one', first)).toBe(true);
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
  expect(summaries.find((s) => s.sessionId === 'two')?.inferredAction).toEqual({
    ...action,
    turnId: first.turnId,
  });
  expect(await reconcileAction('two')).toBe(true);
  expect(await acceptAction('two', first, action)).toBe(false);
});

it.each(['MERGED', 'CLOSED'] as const)(
  'retires the linked decision on %s and republishes the unrelated chat action',
  async (prState) => {
    const { reserveAction, acceptAction } = agentSessionAccessor;
    await db.prisma.agentSession.update({ where: { id: 'one' }, data: { workspacePrId: 'pr' } });
    await reserveAction('one', first);
    await reserveAction('two', first);
    const unrelated = { ...action, text: 'Choose an output directory?' };
    await acceptAction('two', first, unrelated);
    expect(await acceptAction('one', first, action)).toBe(true);
    expect((await agentSessionAccessor.findById('one'))?.actionContext).toMatchObject({
      prIds: ['pr'],
    });
    const observed = await workspacePrSnapshotService.acceptMonitoredObservation({
      target: { workspaceId: 'w', prId: 'pr' },
      expectedPrRevision: 0,
      expectedEventEpoch: 0,
      observation: { ...redObservation, prState },
    });
    expect(observed.applied).toBe(true);
    expect((await agentSessionAccessor.findById('two'))?.inferredAction).toEqual(unrelated);
    expect(await reserveAction('one', next)).toBe(false);
    expect((await agentSessionAccessor.findById('one'))?.inferredAction).toBeNull();
    const { services, lifecycle } = createDefaultApplicationDependencies();
    const { workspaceSnapshotStore } = services;
    vi.spyOn(workspaceSnapshotStore, 'getByWorkspaceId').mockReturnValue(
      unsafeCoerce({ projectId: 'p' })
    );
    const upsert = vi
      .spyOn(workspaceSnapshotStore, 'upsert')
      .mockReturnValue({ accepted: true, changed: true, emitted: true });
    try {
      lifecycle.eventCollector.start();
      services.prSnapshotService.emit(PR_SNAPSHOT_UPDATED, {
        prId: 'pr',
        workspaceId: 'w',
        previousPrState: 'OPEN',
        prState,
      });
      await vi.waitFor(() =>
        expect(upsert).toHaveBeenCalledWith(
          'w',
          expect.objectContaining({
            sessionSummaries: expect.arrayContaining([
              expect.objectContaining({
                sessionId: 'two',
                inferredAction: { ...unrelated, turnId: first.turnId },
              }),
            ]),
          }),
          'event:pr_completion',
          expect.any(Number)
        )
      );
      expect(JSON.stringify(upsert.mock.calls)).not.toContain(action.text);
    } finally {
      lifecycle.eventCollector.stop();
      vi.restoreAllMocks();
    }
    expect(
      await workspacePrSnapshotService.dismissCompletedPRs('w', new Date(action.timestamp))
    ).toBe(true);
    expect(await acceptAction('one', first, action)).toBe(false);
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
            expect.objectContaining({
              sessionId: 'one',
              inferredAction: { ...action, turnId: first.turnId },
            }),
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

it('keeps a published suggestion when stopping and protects a later reservation', async () => {
  expect(await agentSessionAccessor.reserveAction('two', first)).toBe(true);
  expect(await agentSessionAccessor.acceptAction('two', first, action)).toBe(true);
  await agentSessionAccessor.releaseAction('two');
  expect((await agentSessionAccessor.findById('two'))?.inferredAction).toMatchObject({
    text: action.text,
  });
  expect(await agentSessionAccessor.reserveAction('two', next)).toBe(true);
  await agentSessionAccessor.releaseAction('two', first.turnId);
  expect(await agentSessionAccessor.acceptAction('two', next, action)).toBe(true);
});

it.each(['rewrite', 'stop', 'request replacement'] as const)(
  'rejects a late result after %s',
  async (change) => {
    const { services, lifecycle } = createDefaultApplicationDependencies();
    const domain = services.sessionDomainService;
    const collector = lifecycle.eventCollector;
    try {
      collector.start();
      expect(await agentSessionAccessor.reserveAction('two', first)).toBe(true);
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

it.each(['pending', 'accepted'] as const)(
  'retargets the %s action on JSONL reload without reviving it after a rewrite',
  async (state) => {
    const { services, lifecycle } = createDefaultApplicationDependencies();
    const { sessionDomainService: domain, sessionInterceptorBridge } = services;
    const prompt = {
      type: 'user' as const,
      content: 'Update the package',
      timestamp: '2026-12-14T10:00:00.000Z',
    };
    const reply = {
      type: 'assistant' as const,
      content: 'Approve the patch?',
      timestamp: action.timestamp,
    };
    domain.injectCommittedUserMessage('one', prompt.content);
    const live = domain.appendClaudeEvent('one', {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: reply.content }] },
      timestamp: reply.timestamp,
    });
    const target = workspaceActionTarget(
      sessionInterceptorBridge.getSessionConversationHistory('one', '')
    );
    if (!target) {
      throw new Error('Expected an assistant turn');
    }
    expect(target.sourceMessageId).toEqual(live.messageId);
    const source = { ...target, turnId: 'live-turn' };
    const original = { ...action, sourceMessageId: target.sourceMessageId };
    await agentSessionAccessor.reserveAction('one', source);
    if (state === 'accepted') {
      await agentSessionAccessor.acceptAction('one', source, original);
    }
    const collector = lifecycle.eventCollector;
    try {
      domain.clearSession('one');
      collector.start();
      const reload = (content: string) =>
        domain.replaceTranscript(
          'one',
          buildTranscriptFromHistory([
            prompt,
            { ...reply, content, uuid: 'provider', timestamp: '2026-12-14T10:01:00.500Z' },
          ]),
          { historySource: 'jsonl' }
        );
      reload(reply.content);
      if (state === 'pending') {
        expect(await agentSessionAccessor.acceptAction('one', source, original)).toBe(true);
      }
      expect(await agentSessionAccessor.findById('one')).toMatchObject({
        actionTurnId: source.turnId,
        actionSourceHash: source.sourceHash,
        inferredAction: { ...action, sourceMessageId: 'provider-1' },
      });
      reload('I completed the work.');
      reload(reply.content);
      expect(await agentSessionAccessor.acceptAction('one', source, original)).toBe(false);
      expect((await agentSessionAccessor.findById('one'))?.inferredAction).toBeNull();
    } finally {
      collector.stop();
      domain.clearSession('one', { permanentlyDeleted: true });
    }
  }
);

it.each(['reference', 'main delivery', 'merge question'] as const)(
  'fences a pending %s on completion and preserves an unrelated active PR session',
  async (mode) => {
    const { services } = createDefaultApplicationDependencies();
    const { sessionDataService, sessionDomainService } = services;
    await db.prisma.workspacePR.create({
      data: {
        id: 'sibling',
        workspaceId: 'w',
        number: 2,
        url: 'https://github.com/org/repo/pull/2',
        state: 'OPEN',
      },
    });
    await db.prisma.agentSession.update({
      where: { id: 'two' },
      data: { workspacePrId: 'sibling' },
    });
    await agentSessionAccessor.reserveAction('two', next);
    await agentSessionAccessor.acceptAction('two', next, action);
    if (mode === 'main delivery') {
      await db.prisma.workspacePRDelivery.create({
        data: {
          id: 'batch',
          workspaceId: 'w',
          sessionId: 'one',
          state: 'DELIVERED',
          eventIds: ['event'],
          events: {
            create: {
              id: 'event',
              workspaceId: 'w',
              prId: 'pr',
              kind: 'CI_FAILED',
              deduplicationKey: 'failure',
              payload: {},
            },
          },
        },
      });
      // The bridge skips the PR delivery card, so the previous prompt still
      // supplies #2 even though the current turn belongs to the batch for #1.
      sessionDomainService.injectCommittedUserMessage('one', 'Review PR #2.');
      sessionDomainService.appendClaudeEvent('one', {
        type: 'pr_update',
        text: '<!-- factory-factory-pr-event:batch -->\nCI failed.',
      });
    }
    const text =
      mode === 'reference'
        ? 'Approve PR #1?'
        : mode === 'merge question'
          ? 'Should I merge?'
          : 'Approve the fix?';
    const source = {
      ...first,
      ...actionPRReferences([
        ...services.sessionInterceptorBridge.getSessionConversationHistory('one', ''),
        { type: 'assistant', content: text, timestamp: action.timestamp },
      ]),
    };
    try {
      expect(await sessionDataService.reserveAction('one', source)).toBe(true);
      const ids = mode === 'merge question' ? ['pr', 'sibling'] : ['pr'];
      expect((await agentSessionAccessor.findById('one'))?.actionContext).toMatchObject({
        prIds: ids,
      });
      const result = await workspacePrSnapshotService.acceptMonitoredObservation({
        target: { workspaceId: 'w', prId: 'pr' },
        expectedPrRevision: 0,
        expectedEventEpoch: 0,
        observation: { ...redObservation, prState: 'MERGED' },
      });
      expect(result.applied).toBe(true);
      expect(await agentSessionAccessor.acceptAction('one', source, action)).toBe(false);
      expect((await agentSessionAccessor.findById('two'))?.inferredAction).toEqual(action);
      await workspacePrSnapshotService.dismissCompletedPRs('w', new Date(action.timestamp));
      expect(await agentSessionAccessor.acceptAction('one', source, action)).toBe(false);
    } finally {
      sessionDomainService.clearSession('one', { permanentlyDeleted: true });
    }
  }
);

it('marks only the displayed inference done, even after a transcript reload or later turn', async () => {
  const {
    services: { sessionDataService: data },
  } = createDefaultApplicationDependencies();
  await data.reserveAction('one', first);
  expect(await data.acceptAction('one', first, action)).toBe(true);
  await data.reserveAction('two', next);
  await data.acceptAction('two', next, action);
  const get = (id: string) => agentSessionAccessor.findById(id);
  const original = await get('one');
  await data.reconcileAction('one', { ...first, sourceMessageId: 'reloaded' });
  expect(await data.dismissInferredAction('one', first.turnId)).toBe(true);
  expect(await get('one')).toMatchObject({
    inferredAction: null,
    actionTurnId: null,
    updatedAt: original?.updatedAt,
  });
  expect(await data.acceptAction('one', first, action)).toBe(false);
  expect((await get('two'))?.inferredAction).toEqual(action);
  await data.reserveAction('one', next);
  expect(await data.dismissInferredAction('one', next.turnId)).toBe(false);
  await data.acceptAction('one', next, action);
  expect(await data.dismissInferredAction('one', first.turnId)).toBe(false);
  expect((await get('one'))?.inferredAction).toEqual(action);
});

it('publishes a human answer immediately, even if classification fails, and fences Done and Undo', async () => {
  const {
    services: { sessionDataService: data },
  } = createDefaultApplicationDependencies();
  const read = async () =>
    buildWorkspaceSessionSummaries(
      await agentSessionAccessor.findByWorkspaceId('w'),
      () => ({
        phase: 'idle',
        processState: 'alive',
        activity: 'IDLE',
        updatedAt: action.timestamp,
      }),
      new Map()
    ).find((s) => s.sessionId === 'one');
  const source = { ...first, replyAt: action.timestamp };
  await data.reserveAction('one', source);
  await data.releaseAction('one', source.turnId);
  expect((await read())?.inferredAction).toMatchObject({
    kind: 'reply',
    text: 'Answer ready',
    turnId: first.turnId,
    sourceMessageId: first.sourceMessageId,
  });
  const token = await data.markAttentionDone('one', first.turnId, 'diff');
  expect(token).toBeTruthy();
  expect(await data.acceptAction('one', source, action)).toBe(true);
  expect((await read())?.inferredAction).toBeUndefined();
  expect((await read())?.dismissedAttentionKey).toBe('diff');
  expect(await data.undoAttentionDone('one', token!)).toBe(true);
  expect((await read())?.inferredAction).toMatchObject(action);
  const again = await data.markAttentionDone('one', first.turnId, 'diff');
  expect(await data.undoAttentionDone('one', token!)).toBe(false);
  await data.reserveAction('one', { ...next, replyAt: action.timestamp });
  expect(await data.undoAttentionDone('one', again!)).toBe(false);
  expect(await data.markAttentionDone('one', first.turnId, null)).toBeNull();
  expect((await read())?.inferredAction?.turnId).toBe(next.turnId);
  expect((await read())?.dismissedAttentionKey).toBeUndefined();
});

it('undoes a new review without reopening an answer already marked done', async () => {
  const {
    services: { sessionDataService: data },
  } = createDefaultApplicationDependencies();
  await data.reserveAction('one', { ...first, replyAt: action.timestamp });
  const answer = await data.markAttentionDone('one', first.turnId, 'diff');
  const review = await data.markAttentionDone('one', null, 'new-review');
  expect(await data.undoAttentionDone('one', review!)).toBe(true);
  expect((await agentSessionAccessor.findById('one'))?.attentionDismissal).toEqual({
    turnId: first.turnId,
    key: 'diff',
  });
  expect(await data.undoAttentionDone('one', answer!)).toBe(false);
});

it('can dismiss a workspace review without a turn and undo without changing activity', async () => {
  const {
    services: { sessionDataService: data },
  } = createDefaultApplicationDependencies();
  const original = await agentSessionAccessor.findById('one');
  const token = await data.markAttentionDone('one', null, 'review');
  expect(await agentSessionAccessor.findById('one')).toMatchObject({
    updatedAt: original?.updatedAt,
    attentionDismissal: { turnId: null, key: 'review', token },
  });
  expect(await data.undoAttentionDone('one', token!)).toBe(true);
  expect((await agentSessionAccessor.findById('one'))?.attentionDismissal).toBeNull();
});

it('keeps a post-merge recovery step through the terminal PR observation', async () => {
  const source = { ...first, replyAt: action.timestamp, delegatedMerge: true, prNumbers: [1] };
  await agentSessionAccessor.reserveAction('one', source);
  await agentSessionAccessor.acceptAction('one', source, {
    ...action,
    kind: 'reply',
    text: 'Merged',
  });
  expect((await agentSessionAccessor.findById('one'))?.inferredAction).toMatchObject({
    kind: 'reply',
    delegatedMerge: true,
    text: 'Merged',
  });
  await workspacePrSnapshotService.acceptMonitoredObservation({
    target: { workspaceId: 'w', prId: 'pr' },
    expectedPrRevision: 0,
    expectedEventEpoch: 0,
    observation: { ...redObservation, prState: 'MERGED' },
  });
  const recovery = { ...action, kind: 'recovery' as const, text: 'Restart the existing project' };
  expect(await agentSessionAccessor.acceptAction('one', source, recovery)).toBe(true);
  expect((await agentSessionAccessor.findById('one'))?.inferredAction).toEqual(recovery);
});

it('retains an answer across transcript hydration with an automated merge confirmation', async () => {
  const { services, lifecycle } = createDefaultApplicationDependencies();
  const { sessionDomainService: domain, workspaceMetadata, sessionDataService: data } = services;
  const prompt = {
    type: 'user' as const,
    content: 'What did the audit find?',
    timestamp: '2026-12-14T10:00:00.000Z',
  };
  const answer = {
    type: 'assistant' as const,
    content: 'Two issues need attention.',
    timestamp: action.timestamp,
  };
  const hydrate = (uuid: string) =>
    domain.replaceTranscript(
      'one',
      buildTranscriptFromHistory([
        prompt,
        { ...answer, uuid },
        {
          ...prompt,
          content: '<!-- factory-factory-pr-event:batch -->\nPR #1 merged.',
          timestamp: '2026-12-14T10:02:00.000Z',
        },
        { ...answer, content: 'Merge confirmed.', timestamp: '2026-12-14T10:03:00.000Z' },
      ]),
      { historySource: 'jsonl' }
    );
  try {
    domain.replaceTranscript('one', buildTranscriptFromHistory([prompt, answer]));
    await workspaceMetadata?.schedule('one');
    const saved = await agentSessionAccessor.findById('one');
    expect(saved?.inferredAction).toMatchObject({ kind: 'reply', text: 'Answer ready' });
    lifecycle.eventCollector.start();
    const token = await data.markAttentionDone('one', saved!.actionTurnId!, null);
    hydrate('restored');
    expect(await data.undoAttentionDone('one', token!)).toBe(true);
    expect(await agentSessionAccessor.findById('one')).toMatchObject({
      inferredAction: { kind: 'reply', sourceMessageId: 'restored-1' },
      actionTurnId: saved?.actionTurnId,
    });
  } finally {
    lifecycle.eventCollector.stop();
    domain.clearSession('one', { permanentlyDeleted: true });
    await workspaceMetadata?.stop();
  }
});
