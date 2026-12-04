import { describe, expect, it } from 'vitest';
import {
  getLogsGroupStatus,
  getSetupLogsStatus,
  getStreamingLogsStatus,
  isLogsBottomTab,
  LOG_SOURCES,
  type LogStatus,
} from './right-panel-logs';

describe('isLogsBottomTab', () => {
  it('accepts the log tabs and rejects the terminal', () => {
    expect(isLogsBottomTab('setup-logs')).toBe(true);
    expect(isLogsBottomTab('dev-logs')).toBe(true);
    expect(isLogsBottomTab('post-run-logs')).toBe(true);
    expect(isLogsBottomTab('terminal')).toBe(false);
  });

  it('lists every log tab once, in display order', () => {
    expect(LOG_SOURCES.map(({ tab, label }) => [tab, label])).toEqual([
      ['setup-logs', 'Setup'],
      ['dev-logs', 'Dev'],
      ['post-run-logs', 'Post-Run'],
    ]);
  });
});

describe('getSetupLogsStatus', () => {
  it.each([
    ['READY', 'success'],
    ['ARCHIVING', 'success'],
    ['ARCHIVED', 'success'],
    ['FAILED', 'danger'],
    ['NEW', 'working'],
    ['PROVISIONING', 'working'],
    [undefined, 'working'],
  ] as const)('maps %s to %s', (status, expected) => {
    expect(getSetupLogsStatus(status)).toBe(expected);
  });
});

describe('getStreamingLogsStatus', () => {
  it('is connected while the socket is open, even after an earlier drop', () => {
    expect(getStreamingLogsStatus({ connected: true, hasDisconnected: false })).toBe('success');
    expect(getStreamingLogsStatus({ connected: true, hasDisconnected: true })).toBe('success');
  });

  it('fails once a connection dropped and is connecting before the first one', () => {
    expect(getStreamingLogsStatus({ connected: false, hasDisconnected: true })).toBe('danger');
    expect(getStreamingLogsStatus({ connected: false, hasDisconnected: false })).toBe('working');
  });
});

describe('getLogsGroupStatus', () => {
  const group = (setup: LogStatus, dev: LogStatus, postRun: LogStatus) =>
    getLogsGroupStatus({
      setupLogsStatus: setup,
      devLogsStatus: dev,
      postRunLogsStatus: postRun,
    });

  it('follows setup while it runs or after it fails, whatever the streams say', () => {
    expect(group('danger', 'success', 'success')).toBe('danger');
    expect(group('working', 'danger', 'danger')).toBe('working');
    expect(group('working', 'success', 'success')).toBe('working');
  });

  it('after setup succeeds, a failed stream wins over a connecting one', () => {
    expect(group('success', 'danger', 'working')).toBe('danger');
    expect(group('success', 'working', 'danger')).toBe('danger');
    expect(group('success', 'working', 'success')).toBe('working');
    expect(group('success', 'success', 'working')).toBe('working');
    expect(group('success', 'success', 'success')).toBe('success');
  });
});
