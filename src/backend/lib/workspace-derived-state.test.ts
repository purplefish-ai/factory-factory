import { describe, expect, it, vi } from 'vitest';
import { KanbanColumn, PRState, RatchetState, WorkspaceStatus } from '@/shared/core';
import {
  assembleWorkspaceDerivedState,
  type WorkspaceDerivedStateInput,
} from './workspace-derived-state';

function makeInput(
  overrides: Partial<WorkspaceDerivedStateInput> = {}
): WorkspaceDerivedStateInput {
  return {
    lifecycle: WorkspaceStatus.READY,
    archiveIncomplete: false,
    prUrl: null,
    prState: PRState.NONE,
    prCiStatus: 'UNKNOWN',
    ratchetState: RatchetState.IDLE,
    hasHadSessions: true,
    sessionIsWorking: false,
    pendingRequestType: null,
    isSessionStarting: false,
    ratchetEnabled: false,
    hasMergeConflict: false,
    dispatchStalled: false,
    hasBackgroundProcesses: false,
    flowState: {
      phase: 'NO_PR',
      ciObservation: 'CHECKS_UNKNOWN',
      shouldAnimateRatchetButton: false,
    },
    ...overrides,
  };
}

describe('assembleWorkspaceDerivedState', () => {
  it.each([PRState.MERGED, PRState.CLOSED])(
    'moves a workspace with a %s PR from Done to Working for a new chat',
    (prState) => {
      const input = makeInput({
        prState,
        ratchetState: prState === PRState.MERGED ? RatchetState.MERGED : RatchetState.IDLE,
        flowState: {
          phase: prState === PRState.MERGED ? 'MERGED' : 'NO_PR',
          ciObservation: 'CHECKS_PASSED',
          shouldAnimateRatchetButton: false,
        },
      });
      const derive = (overrides: Partial<WorkspaceDerivedStateInput> = {}) =>
        assembleWorkspaceDerivedState(
          { ...input, ...overrides },
          {
            deriveSidebarStatus: () => ({ activityState: 'IDLE', ciState: 'NONE' }),
          }
        );

      expect(derive().kanbanColumn).toBe(KanbanColumn.DONE);
      expect(derive({ isSessionStarting: true })).toMatchObject({
        kanbanColumn: KanbanColumn.WORKING,
        statusReason: { code: 'STARTING_SESSION' },
      });
      expect(derive({ sessionIsWorking: true })).toMatchObject({
        kanbanColumn: KanbanColumn.WORKING,
        statusReason: { code: 'AGENT_WORKING' },
      });
      expect(
        derive({ sessionIsWorking: true, pendingRequestType: 'permission_request' })
      ).toMatchObject({
        kanbanColumn: KanbanColumn.WAITING,
        statusReason: { code: 'NEEDS_PERMISSION' },
      });
      expect(derive().kanbanColumn).toBe(KanbanColumn.DONE);
      for (const lifecycle of [WorkspaceStatus.ARCHIVING, WorkspaceStatus.ARCHIVED]) {
        expect(derive({ lifecycle, sessionIsWorking: true }).kanbanColumn).toBeNull();
      }
    }
  );

  it('keeps raw activity independent of an outstanding question and terminal PR', () => {
    for (const sessionIsWorking of [true, false]) {
      const result = assembleWorkspaceDerivedState(
        makeInput({ pendingRequestType: 'user_question', sessionIsWorking, prState: 'MERGED' }),
        { deriveSidebarStatus: () => ({ activityState: 'IDLE', ciState: 'MERGED' }) }
      );
      expect(result).toMatchObject({
        isWorking: sessionIsWorking,
        kanbanColumn: 'WAITING',
        statusReason: { code: 'NEEDS_ANSWER', needsUser: true, label: 'Needs your answer' },
      });
    }
  });

  it('projects the kanban column from the status reason it just computed', () => {
    const idle = assembleWorkspaceDerivedState(makeInput(), {
      deriveSidebarStatus: () => ({ activityState: 'IDLE', ciState: 'NONE' }),
    });
    expect(idle.statusReason.code).toBe('IDLE');
    expect(idle.kanbanColumn).toBe(KanbanColumn.DONE);

    const working = assembleWorkspaceDerivedState(makeInput({ sessionIsWorking: true }), {
      deriveSidebarStatus: () => ({ activityState: 'WORKING', ciState: 'NONE' }),
    });
    expect(working.statusReason.code).toBe('AGENT_WORKING');
    expect(working.kanbanColumn).toBe(KanbanColumn.WORKING);
  });

  it('prioritizes setup and archive recovery over a merged PR', () => {
    const derive = (archiveIncomplete: boolean) =>
      assembleWorkspaceDerivedState(
        makeInput({
          lifecycle: WorkspaceStatus.FAILED,
          archiveIncomplete,
          prState: PRState.MERGED,
          ratchetState: RatchetState.MERGED,
          flowState: {
            phase: 'MERGED',
            ciObservation: 'CHECKS_PASSED',
            shouldAnimateRatchetButton: false,
          },
        }),
        { deriveSidebarStatus: () => ({ activityState: 'IDLE', ciState: 'MERGED' }) }
      );

    expect(derive(true)).toMatchObject({
      kanbanColumn: KanbanColumn.WAITING,
      statusReason: { code: 'ARCHIVE_INCOMPLETE', label: 'Finish archiving workspace' },
    });
    expect(derive(false)).toMatchObject({
      kanbanColumn: KanbanColumn.WAITING,
      statusReason: { code: 'SETUP_FAILED' },
    });
  });

  it('maps flow fields and computed values into canonical derived shape', () => {
    const result = assembleWorkspaceDerivedState(
      makeInput({
        prUrl: 'https://github.com/org/repo/pull/1',
        prState: PRState.OPEN,
        prCiStatus: 'PENDING',
        ratchetState: RatchetState.REVIEW_PENDING,
        flowState: {
          phase: 'CI_WAIT',
          ciObservation: 'CHECKS_PENDING',
          shouldAnimateRatchetButton: true,
        },
      }),
      {
        deriveSidebarStatus: () => ({ activityState: 'IDLE', ciState: 'RUNNING' }),
      }
    );

    expect(result).toEqual({
      isWorking: false,
      kanbanColumn: KanbanColumn.WORKING,
      sidebarStatus: { activityState: 'IDLE', ciState: 'RUNNING' },
      ratchetButtonAnimated: true,
      flowPhase: 'CI_WAIT',
      ciObservation: 'CHECKS_PENDING',
      statusReason: {
        code: 'WAITING_FOR_CI',
        label: 'Waiting for CI',
        tone: 'waiting',
        needsUser: false,
      },
    });
  });

  it('marks the workspace working when a session is actively working', () => {
    const deriveSidebarStatus = vi.fn(() => ({
      activityState: 'WORKING' as const,
      ciState: 'NONE' as const,
    }));

    const result = assembleWorkspaceDerivedState(makeInput({ sessionIsWorking: true }), {
      deriveSidebarStatus,
    });

    expect(result.isWorking).toBe(true);
    expect(deriveSidebarStatus).toHaveBeenCalledWith(expect.objectContaining({ isWorking: true }));
  });
});
