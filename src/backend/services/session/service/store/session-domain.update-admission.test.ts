import { beforeEach, expect, it } from 'vitest';
import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import type { QueuedMessage } from '@/shared/acp-protocol';
import { SessionDomainService } from './session-domain.service';

let domain: SessionDomainService;
const message: QueuedMessage = {
  id: 'first',
  text: 'Initial task',
  timestamp: '2026-10-29T00:00:00.000Z',
  settings: {
    selectedModel: null,
    reasoningEffort: null,
    thinkingEnabled: false,
    planModeEnabled: false,
  },
};

beforeEach(() => {
  domain = new SessionDomainService();
});

it('counts queued work and rejects new input during update preparation', () => {
  expect(domain.hasPendingUpdateWork()).toBe(false);
  domain.enqueue('s1', message);
  expect(domain.hasPendingUpdateWork()).toBe(true);
  domain.removeQueuedMessage('s1', message.id);
  expect(domain.hasPendingUpdateWork()).toBe(false);
  applicationUpdateAdmission.tryClose(() => false);
  try {
    expect(domain.enqueue('s1', message)).toMatchObject({
      error: expect.stringContaining('update'),
    });
    expect(domain.getQueueSnapshot('s1')).toEqual([]);
  } finally {
    applicationUpdateAdmission.release();
  }
});
