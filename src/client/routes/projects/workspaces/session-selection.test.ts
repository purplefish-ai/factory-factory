import { describe, expect, it } from 'vitest';
import {
  chooseSession,
  createSessionSelection,
  getSessionLink,
  reconcileSessionSelection,
  resolveSelectedSessionId,
  type SessionSelectionInputs,
} from './session-selection';

describe('resolveSelectedSessionId', () => {
  it('keeps current selection while sessions are still loading', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: 's2',
      persistedSessionId: 's2',
      initialDbSessionId: 's1',
      sessionIds: [],
    });

    expect(selected).toBe('s2');
  });

  it('keeps current selection when still valid', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: 's2',
      persistedSessionId: 's1',
      initialDbSessionId: 's1',
      sessionIds: ['s1', 's2'],
    });

    expect(selected).toBe('s2');
  });

  it('restores persisted selection when current is invalid', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: 'missing',
      persistedSessionId: 's2',
      initialDbSessionId: 's1',
      sessionIds: ['s1', 's2'],
    });

    expect(selected).toBe('s2');
  });

  it('falls back to initial session when persisted is not available', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: null,
      persistedSessionId: 'missing',
      initialDbSessionId: 's2',
      sessionIds: ['s1', 's2'],
    });

    expect(selected).toBe('s2');
  });

  it('preserves a pending explicit selection while session list catches up', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: 's3',
      persistedSessionId: 's3',
      initialDbSessionId: 's1',
      sessionIds: ['s1', 's2'],
      pendingSelectionId: 's3',
      pendingSelectionSetAtMs: 1000,
      nowMs: 1200,
    });

    expect(selected).toBe('s3');
  });

  it('does not preserve pending selection after grace period expires', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: 's3',
      persistedSessionId: 's3',
      initialDbSessionId: 's1',
      sessionIds: ['s1', 's2'],
      pendingSelectionId: 's3',
      pendingSelectionSetAtMs: 1000,
      nowMs: 7000,
    });

    expect(selected).toBe('s1');
  });

  it('falls back to the first session when no preference is valid', () => {
    const selected = resolveSelectedSessionId({
      currentSelectedDbSessionId: null,
      persistedSessionId: 'missing',
      initialDbSessionId: 'also-missing',
      sessionIds: ['s1', 's2'],
    });

    expect(selected).toBe('s1');
  });
});

function inputs(overrides: Partial<SessionSelectionInputs> = {}): SessionSelectionInputs {
  return {
    workspaceId: 'ws',
    sessionIds: ['s1', 's2'],
    initialDbSessionId: 's1',
    link: null,
    ...overrides,
  };
}
const noPersisted = () => null;

describe('reconcileSessionSelection', () => {
  it('returns the same state for inputs equal by value, even with a new session array', () => {
    const resolved = reconcileSessionSelection(
      createSessionSelection(null, null, 's1'),
      inputs(),
      noPersisted,
      0
    );
    const again = reconcileSessionSelection(
      resolved,
      inputs({ sessionIds: ['s1', 's2'] }),
      () => {
        throw new Error('An unchanged selection does not read storage');
      },
      0
    );

    expect(again).toBe(resolved);
  });

  it('keeps an explicit choice the list has not caught up with, then settles it', () => {
    const start = reconcileSessionSelection(
      createSessionSelection(null, null, 's1'),
      inputs(),
      noPersisted,
      0
    );
    const chosen = chooseSession(start, 'new', 1000);

    const waiting = reconcileSessionSelection(chosen, inputs(), () => 'new', 1200);
    expect(waiting.selectedId).toBe('new');
    expect(waiting.pending).toEqual({ id: 'new', setAtMs: 1000 });

    const listed = reconcileSessionSelection(
      waiting,
      inputs({ sessionIds: ['s1', 's2', 'new'] }),
      () => 'new',
      1400
    );
    expect(listed.selectedId).toBe('new');
    expect(listed.pending).toBeNull();
  });

  it('falls back once a pending choice outlives its grace period, without a list change', () => {
    const start = reconcileSessionSelection(
      createSessionSelection(null, null, 's1'),
      inputs(),
      noPersisted,
      0
    );
    const waiting = reconcileSessionSelection(
      chooseSession(start, 'new', 1000),
      inputs(),
      () => 'new',
      1200
    );
    expect(reconcileSessionSelection(waiting, inputs(), () => 'new', 5999)).toBe(waiting);

    const expired = reconcileSessionSelection(waiting, inputs(), () => 'new', 6000);
    expect(expired.selectedId).toBe('s1');
    expect(expired.pending).toBeNull();
    expect(reconcileSessionSelection(expired, inputs(), () => 'new', 9000)).toBe(expired);
  });

  it('moves off a removed session to the remembered one', () => {
    const selected = chooseSession(
      reconcileSessionSelection(createSessionSelection(null, null, 's1'), inputs(), noPersisted, 0),
      's2',
      0
    );
    const settled = reconcileSessionSelection(selected, inputs(), () => 's2', 10);
    const removed = reconcileSessionSelection(
      settled,
      inputs({ sessionIds: ['s1'] }),
      () => 's2',
      20
    );

    expect(removed.selectedId).toBe('s1');
  });

  it('follows a link once its session is listed, and again only for a new navigation', () => {
    const link = getSessionLink('s2', 'first-navigation');
    const loading = reconcileSessionSelection(
      createSessionSelection(link, null, null),
      inputs({ sessionIds: [], initialDbSessionId: null, link }),
      noPersisted,
      0
    );
    expect(loading.selectedId).toBe('s2');
    expect(loading.appliedLink).toBeNull();

    const followed = reconcileSessionSelection(loading, inputs({ link }), noPersisted, 0);
    expect(followed.selectedId).toBe('s2');
    expect(followed.appliedLink).toEqual(link);

    const chosen = reconcileSessionSelection(
      chooseSession(followed, 's1', 0),
      inputs({ link }),
      () => 's1',
      0
    );
    expect(chosen.selectedId).toBe('s1');
    expect(chosen.appliedLink).toBe(followed.appliedLink);

    const nextLink = getSessionLink('s2', 'next-navigation');
    const refollowed = reconcileSessionSelection(chosen, inputs({ link: nextLink }), () => 's1', 0);
    expect(refollowed.selectedId).toBe('s2');
    expect(refollowed.appliedLink).toEqual(nextLink);
  });

  it('forgets the followed link when the URL drops it', () => {
    const link = getSessionLink('s2', 'navigation');
    const followed = reconcileSessionSelection(
      createSessionSelection(link, null, 's1'),
      inputs({ link }),
      noPersisted,
      0
    );
    const dropped = reconcileSessionSelection(followed, inputs(), () => 's2', 0);

    expect(dropped.appliedLink).toBeNull();
    expect(dropped.selectedId).toBe('s2');
  });
});
