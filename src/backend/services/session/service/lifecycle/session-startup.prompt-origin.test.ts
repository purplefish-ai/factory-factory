import { beforeEach, describe, expect, it, vi } from 'vitest';
import { userSettingsService } from '@/backend/services/settings';
import { workspaceNotificationService } from '@/backend/services/workspace';
import { createLifecycleHarness } from './session-lifecycle.test-helpers';

vi.mock('@/backend/services/logger.service', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  getCurrentProcessEnv: () => ({ NODE_ENV: 'test' }),
}));

vi.mock('@/backend/services/workspace', () => ({
  workspaceDataService: { findById: vi.fn() },
  workspaceNotificationService: {
    listPendingForDelivery: vi.fn(),
    claimWake: vi.fn(),
    settleWake: vi.fn(),
    releaseWake: vi.fn(),
    markDelivered: vi.fn(),
  },
}));

describe('startup prompt origin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(userSettingsService, 'getTurnLimitMinutes').mockResolvedValue(null);
    vi.mocked(workspaceNotificationService.claimWake).mockResolvedValue(null);
    vi.mocked(workspaceNotificationService.markDelivered).mockResolvedValue();
  });

  it("tags an explicit initial prompt as the user's own", async () => {
    const harness = createLifecycleHarness();
    await harness.service.startSession('session-1', { initialPrompt: 'Please start' });
    expect(harness.sendSessionMessage.mock.calls[0]?.[2]).toEqual([
      expect.objectContaining({ origin: 'HUMAN', text: 'Please start' }),
    ]);
  });

  it('keeps only a label for an automation prompt', async () => {
    const harness = createLifecycleHarness();
    await harness.service.startSession('session-1', {
      initialPrompt: 'Run the audit',
      initialPromptOrigin: 'AUTOMATION',
    });
    expect(harness.sendSessionMessage.mock.calls[0]?.[2]).toEqual([
      expect.objectContaining({ origin: 'AUTOMATION', text: 'initial prompt' }),
    ]);
  });

  it('tags the substituted default prompt as system when no options are given', async () => {
    const harness = createLifecycleHarness();
    await harness.service.startSession('session-1');
    expect(harness.sendSessionMessage.mock.calls[0]?.[1]).toBe('Continue with the task.');
    expect(harness.sendSessionMessage.mock.calls[0]?.[2]).toEqual([
      expect.objectContaining({ origin: 'SYSTEM' }),
    ]);
  });

  it('tags the default continuation prompt as system', async () => {
    const harness = createLifecycleHarness();
    await harness.service.startSession('session-1', {
      initialPrompt: 'Continue with the task.',
      initialPromptIsDefault: true,
    });
    expect(harness.sendSessionMessage.mock.calls[0]?.[2]).toEqual([
      expect.objectContaining({ origin: 'SYSTEM', text: 'initial prompt' }),
    ]);
  });
});
