import { expect, it, vi } from 'vitest';
import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { WorkspaceSnapshotStore } from '@/backend/services/workspace';
import { deriveWorkspaceSidebarStatus } from '@/shared/core';
import { deriveWorkspacePRSummary } from '@/shared/workspace-pr-summary';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createHumanPrompts, stageWorkspaceFollowUp } from './workspace-follow-up.orchestrator';

it.each(['MERGED', 'CLOSED'] as const)(
  'publishes a durable %s follow-up as idle and retains Working precedence',
  async (state) => {
    const store = new WorkspaceSnapshotStore();
    store.configure({
      deriveSidebarStatus: deriveWorkspaceSidebarStatus,
    });
    const historical = {
      id: 'pr',
      url: 'https://github.com/org/repo/pull/1',
      number: 1,
      title: null,
      headRefName: null,
      baseRefName: null,
      state,
      reviewState: null,
      ciStatus: 'SUCCESS' as const,
      hasMergeConflict: false,
      syncedAt: null,
      revision: 1,
    };
    const prs = [{ ...historical, completionDismissed: true, revision: 2 }];
    const prSummary = deriveWorkspacePRSummary(prs, true);
    const workspace = {
      id: 'ws',
      projectId: 'project',
      status: 'READY',
      prs,
      prSummary,
      prState: prSummary.state,
      prCiStatus: prSummary.ciStatus,
      ratchetState: prSummary.ratchetState,
      prHasMergeConflict: false,
    };
    const dismissCompletedPRs = vi.fn().mockResolvedValue(true);
    const ports = unsafeCoerce<Parameters<typeof stageWorkspaceFollowUp>[0]>({
      sessionDataService: {
        findWorkspaceIdForSession: vi.fn().mockResolvedValue('ws'),
      },
      workspacePrSnapshotService: { dismissCompletedPRs },
      workspaceDataService: { findById: vi.fn().mockResolvedValue(workspace) },
      workspaceSnapshotStore: store,
    });
    const tx = unsafeCoerce<Parameters<ReturnType<typeof stageWorkspaceFollowUp>>[0]>({});
    const followUp = async (at: Date) => await (await stage(tx, 'ws', at))?.();
    const stage = stageWorkspaceFollowUp(ports);
    try {
      const summary = deriveWorkspacePRSummary([historical], true);
      store.upsert(
        'ws',
        {
          projectId: 'project',
          status: 'READY',
          hasHadSessions: true,
          prs: [historical],
          prSummary: summary,
          prState: summary.state,
          ratchetState: summary.ratchetState,
          ratchetEnabled: true,
        },
        'seed',
        1
      );
      expect(store.getByWorkspaceId('ws')?.kanbanColumn).toBe('DONE');
      const acceptedAt = new Date();
      await followUp(acceptedAt);
      expect(dismissCompletedPRs).toHaveBeenCalledWith('ws', acceptedAt, tx);
      expect(store.getByWorkspaceId('ws')).toMatchObject({
        kanbanColumn: 'DONE',
        statusReason: { code: 'IDLE' },
        prs: [expect.objectContaining({ state, completionDismissed: true })],
      });
      // A projection read before admission can complete afterwards with a later clock.
      store.upsert(
        'ws',
        {
          prs: [historical],
          prSummary: summary,
          prState: summary.state,
          ratchetState: summary.ratchetState,
        },
        'projection:pr_authoritative',
        Date.now() + 1
      );
      expect(store.getByWorkspaceId('ws')?.kanbanColumn).toBe('DONE');
      store.upsert('ws', { isWorking: true }, 'active', Date.now() + 10);
      expect(store.getByWorkspaceId('ws')?.kanbanColumn).toBe('WORKING');
      store.upsert('ws', { isWorking: false }, 'idle', Date.now() + 20);
      expect(store.getByWorkspaceId('ws')?.kanbanColumn).toBe('DONE');
      workspace.status = 'ARCHIVED';
      const publish = vi.spyOn(store, 'upsert');
      await followUp(acceptedAt);
      expect(publish).not.toHaveBeenCalled();
      dismissCompletedPRs.mockResolvedValue(true);
      vi.spyOn(ports.workspaceDataService, 'findById').mockRejectedValueOnce(
        new Error('Read unavailable')
      );
      await expect(followUp(acceptedAt)).resolves.toBeUndefined();
      dismissCompletedPRs.mockResolvedValue(false);
      await followUp(acceptedAt);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      store.clear();
    }
  }
);

it('does not resurrect a removed workspace when its READY follow-up read finishes later', async () => {
  const store = new WorkspaceSnapshotStore();
  store.configure({
    deriveSidebarStatus: deriveWorkspaceSidebarStatus,
  });
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  store.upsert('ws', { projectId: 'project', status: 'READY' }, 'seed', 1);
  const tx = unsafeCoerce<Parameters<ReturnType<typeof stageWorkspaceFollowUp>>[0]>({});
  const followUp = async (at: Date) => await (await stage(tx, 'ws', at))?.();
  const stage = stageWorkspaceFollowUp(
    unsafeCoerce<Parameters<typeof stageWorkspaceFollowUp>[0]>({
      sessionDataService: { findWorkspaceIdForSession: async () => 'ws' },
      workspacePrSnapshotService: { dismissCompletedPRs: async () => true },
      workspaceDataService: {
        findById: () => {
          const ready = { id: 'ws', projectId: 'project', status: 'READY', prs: [] };
          vi.setSystemTime(1500);
          store.remove('ws');
          vi.setSystemTime(2000);
          return Promise.resolve(ready);
        },
      },
      workspaceSnapshotStore: store,
    })
  );
  try {
    await followUp(new Date(1000));
    expect(store.getByWorkspaceId('ws')).toBeUndefined();
  } finally {
    store.clear();
    vi.useRealTimers();
  }
});

it('closes cancellation and delivery decisions during writer handoff', async () => {
  const prompts = createHumanPrompts(() => {
    throw new Error('accessed ports');
  });
  expect(applicationUpdateAdmission.tryClose(() => false)).toBe(true);
  try {
    await expect(prompts.cancelHuman('s', 'm')).rejects.toThrow('application update');
    await expect(prompts.decide({ sessionId: 's', generation: 'g', revision: 1 })).rejects.toThrow(
      'application update'
    );
  } finally {
    applicationUpdateAdmission.release();
  }
});
