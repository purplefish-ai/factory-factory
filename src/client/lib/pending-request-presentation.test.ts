import { describe, expect, it } from 'vitest';
import {
  getPendingRequestPresentation,
  MIXED_PENDING_REQUESTS,
  summarizePendingRequests,
} from './pending-request-presentation';
import { getStatusToneStyle } from './status-tones';

describe('pending request presentation', () => {
  it.each(['REVIEW', 'toString', '__proto__'])(
    'provides a complete safe fallback for %s',
    (type) => {
      const presentation = getPendingRequestPresentation(type);
      expect(presentation).toMatchObject({
        description: 'Waiting for your input to continue',
        label: 'Needs input',
        waitingText: 'Waiting for your input',
      });
      expect(presentation.icon).toBeDefined();
      expect(presentation.composerPlaceholder).toContain('Respond');
    }
  );
});

describe('summarizePendingRequests', () => {
  it('is null when nothing is pending', () => {
    expect(summarizePendingRequests([])).toBeNull();
    expect(summarizePendingRequests([null, undefined])).toBeNull();
  });

  it('keeps the one kind the group shares', () => {
    expect(summarizePendingRequests([null, 'user_question', 'user_question'])).toBe(
      'user_question'
    );
  });

  it('presents a mix of kinds as the generic needs-you request', () => {
    const summary = summarizePendingRequests(['user_question', null, 'permission_request']);
    expect(summary).toBe(MIXED_PENDING_REQUESTS);
    expect(getPendingRequestPresentation(summary ?? '')).toBe(
      getPendingRequestPresentation('REVIEW')
    );
    expect(getPendingRequestPresentation(summary ?? '').icon).toBe(
      getStatusToneStyle('attention').icon
    );
  });
});
