import { expect, it } from 'vitest';
import { POLL_INTERVAL_MS } from './query-options';
import { toolAuditStatusInterval } from './tool-audit-queries';

it('polls while the log is on', () => {
  expect(toolAuditStatusInterval({ data: { enabled: true }, status: 'success' })).toBe(
    POLL_INTERVAL_MS.localStatus
  );
});

it('does not poll while the log is off, so a user who never enables it costs one read', () => {
  expect(toolAuditStatusInterval({ data: { enabled: false }, status: 'success' })).toBe(false);
});

it('keeps polling slowly after the first read failed, so the banner is not blank until a reload', () => {
  expect(toolAuditStatusInterval({ data: undefined, status: 'error' })).toBe(
    POLL_INTERVAL_MS.background
  );
});

it('keeps polling at the fast rate when a later read fails while the log is on', () => {
  expect(toolAuditStatusInterval({ data: { enabled: true }, status: 'error' })).toBe(
    POLL_INTERVAL_MS.localStatus
  );
});
