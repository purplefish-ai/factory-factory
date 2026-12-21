import { expect, it } from 'vitest';
import { SessionDomainService } from './session-domain.service';

it('peeks an existing transcript without creating a store for an unknown session', () => {
  const domain = new SessionDomainService();
  expect(domain.peekTranscript('never-seen')).toEqual([]);
  // Had the peek created a store, this would report an initialized, empty one.
  expect(domain.isHistoryHydrated('never-seen')).toBe(false);
  domain.getTranscriptSnapshot('known');
  expect(domain.peekTranscript('known')).toEqual([]);
});
