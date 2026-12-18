import { describe, expect, it, vi } from 'vitest';
import { PromptTimeoutError } from '@/backend/services/session/service/acp';
import { SessionPromptNotSentError } from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import type { PromptProvenance } from '@/shared/activity-ledger';
import { SessionService, type SessionActivityPort } from './session.service';

vi.mock('@/backend/services/settings', () => ({
  userSettingsService: { getTurnLimitMinutes: vi.fn(async () => null) },
}));

function setup() {
  const runtimeManager = {
    getClient: vi.fn().mockReturnValue({ supportsImages: () => true }),
    sendPrompt: vi.fn(),
    steerSession: vi.fn(),
    stopAndQuiesceObserved: vi.fn(),
    isSessionWorking: vi.fn().mockReturnValue(false),
  };
  const activity = {
    beginTurn: vi.fn().mockReturnValue({ turn: 1 }),
    recordSteered: vi.fn(),
    noteIntervention: vi.fn(),
    endTurn: vi.fn(),
    abandonTurn: vi.fn(),
  } satisfies SessionActivityPort;
  const service = new SessionService({
    runtimeManager: runtimeManager as never,
    sessionDomainService: { setRuntimeSnapshot: vi.fn(), markIdle: vi.fn() } as never,
    acpEventProcessor: {
      getWorkspaceId: vi.fn().mockReturnValue('workspace-1'),
      getProvider: vi.fn().mockReturnValue('CODEX'),
      beginPromptTurn: vi.fn().mockReturnValue('attempt'),
      abandonPromptTurn: vi.fn(),
      finishPromptTurn: vi.fn(),
      finalizeOrphanedToolCalls: vi.fn(),
    } as never,
    promptTurnCompletionService: { schedule: vi.fn() } as never,
    lifecycleEventService: { record: vi.fn().mockResolvedValue(undefined) } as never,
    lifecycleGate: {
      getGeneration: () => 0,
      isGenerationCurrent: () => true,
      isSessionStopping: () => false,
    },
  });
  service.configure({
    workspace: {
      markSessionRunning: vi.fn(() => 1),
      markSessionIdle: vi.fn(),
      resetPRDiscoveryBackoff: vi.fn(async () => true),
    },
    activity,
  });
  return { service, runtimeManager, activity };
}

const provenance: PromptProvenance = [
  { origin: 'MAIL', sourceRef: 'mail-1', text: 'workspace mail' },
];

describe('activity ledger hooks in the prompt path', () => {
  it('opens a turn with the prompt origin and closes it with the stop reason', async () => {
    const { service, runtimeManager, activity } = setup();
    runtimeManager.sendPrompt.mockResolvedValue({ stopReason: 'end_turn' });
    await service.sendSessionMessage('session-1', 'hello', provenance);
    expect(activity.beginTurn).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      provenance,
    });
    expect(activity.endTurn).toHaveBeenCalledExactlyOnceWith({ turn: 1 }, 'COMPLETED');
  });

  it.each([
    ['cancelled', 'INTERRUPTED'],
    ['max_tokens', 'COMPLETED'],
  ])('maps stop reason %s to %s', async (stopReason, outcome) => {
    const { service, runtimeManager, activity } = setup();
    runtimeManager.sendPrompt.mockResolvedValue({ stopReason });
    await service.sendSessionMessage('session-1', 'hello', provenance);
    expect(activity.endTurn).toHaveBeenCalledWith({ turn: 1 }, outcome);
  });

  it('closes the turn as FAILED or TIMED_OUT when the prompt throws', async () => {
    const failed = setup();
    failed.runtimeManager.sendPrompt.mockRejectedValue(new Error('provider crashed'));
    await expect(
      failed.service.sendSessionMessage('session-1', 'hello', provenance)
    ).rejects.toThrow();
    expect(failed.activity.endTurn).toHaveBeenCalledWith({ turn: 1 }, 'FAILED');

    const timedOut = setup();
    timedOut.runtimeManager.sendPrompt.mockRejectedValue(new PromptTimeoutError('session-1', 1000));
    await expect(
      timedOut.service.sendSessionMessage('session-1', 'hello', provenance)
    ).rejects.toThrow();
    expect(timedOut.activity.endTurn).toHaveBeenCalledWith({ turn: 1 }, 'TIMED_OUT');
  });

  it('abandons the turn when the guard rejects the prompt before it is sent', async () => {
    const { service, runtimeManager, activity } = setup();
    runtimeManager.sendPrompt.mockRejectedValue(new SessionPromptNotSentError('not sent'));
    await expect(service.sendSessionMessage('session-1', 'hello', provenance)).rejects.toThrow();
    expect(activity.abandonTurn).toHaveBeenCalledExactlyOnceWith({ turn: 1 });
    expect(activity.endTurn).not.toHaveBeenCalled();
  });

  it('records a steered prompt only when it was injected', async () => {
    const { service, runtimeManager, activity } = setup();
    runtimeManager.steerSession.mockResolvedValueOnce({ outcome: 'injected' });
    await service.steerSessionMessage('session-1', 'also this', provenance);
    expect(activity.recordSteered).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      provenance,
    });
    runtimeManager.steerSession.mockResolvedValueOnce({ outcome: 'promptRequired' });
    await service.steerSessionMessage('session-1', 'later', provenance);
    expect(activity.recordSteered).toHaveBeenCalledTimes(1);
  });

  it('never lets a ledger failure slow or fail delivery', async () => {
    const { service, runtimeManager, activity } = setup();
    activity.beginTurn.mockImplementation(() => {
      throw new Error('ledger down');
    });
    activity.endTurn.mockImplementation(() => {
      throw new Error('ledger down');
    });
    runtimeManager.sendPrompt.mockResolvedValue({ stopReason: 'end_turn' });
    await expect(
      service.sendSessionMessage('session-1', 'hello', provenance)
    ).resolves.toBeUndefined();
  });
});
