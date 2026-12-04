import { describe, expect, it } from 'vitest';
import type { WorkspaceWithKanban } from './kanban-card';
import { deriveCardState } from './kanban-card-state';
import { baseWorkspace } from './kanban-card.story-fixtures';

const bare: WorkspaceWithKanban = { ...baseWorkspace, branchName: null, conversationSummary: null };

describe('deriveCardState', () => {
  it('reads an ordinary row', () => {
    expect(deriveCardState(bare)).toEqual({
      isArchived: false,
      ratchetEnabled: true,
      sessionRuntimeError: null,
      showBranch: false,
      // Every row carries a status reason, which the body shows as a chip.
      hasMetadata: true,
    });
  });

  it('shows the branch only when the row has one', () => {
    expect(deriveCardState({ ...bare, branchName: 'feature/auth' }).showBranch).toBe(true);
    expect(deriveCardState(bare).showBranch).toBe(false);
  });

  it.each([
    ['ARCHIVING', true],
    ['ARCHIVED', true],
    ['FAILED', false],
    ['READY', false],
  ] as const)('treats a %s workspace as archived: %s', (status, archived) => {
    expect(deriveCardState({ ...bare, status }).isArchived).toBe(archived);
  });

  it("follows the row's PR-updates setting", () => {
    expect(deriveCardState({ ...bare, ratchetEnabled: false }).ratchetEnabled).toBe(false);
    expect(deriveCardState({ ...bare, ratchetEnabled: true }).ratchetEnabled).toBe(true);
  });

  it('surfaces a session runtime error', () => {
    const state = deriveCardState({
      ...bare,
      sessionSummaries: [
        {
          sessionId: 'session-1',
          name: null,
          workflow: null,
          model: null,
          persistedStatus: 'FAILED',
          runtimePhase: 'error',
          processState: 'stopped',
          activity: 'IDLE',
          updatedAt: '2026-05-29T00:00:00.000Z',
          lastExit: null,
          errorMessage: 'Session crashed',
        },
      ],
    });
    expect(state.sessionRuntimeError).toBe('Session crashed');
  });
});
