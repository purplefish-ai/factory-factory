import { describe, expect, it } from 'vitest';
import { LOGS_PAGE_SIZE } from './server-log-filters';
import {
  groupLogEntries,
  formatPageLabel,
  formatTotalEntriesLabel,
  getLevelBadgeVariant,
  getPaginationState,
  logEntryRowIds,
} from './server-logs-presentation';

describe('getLevelBadgeVariant', () => {
  it('maps each level to a badge variant', () => {
    expect(getLevelBadgeVariant('error')).toBe('destructive');
    expect(getLevelBadgeVariant('warn')).toBe('default');
    expect(getLevelBadgeVariant('info')).toBe('secondary');
    expect(getLevelBadgeVariant('debug')).toBe('outline');
    expect(getLevelBadgeVariant('trace')).toBe('outline');
  });
});

describe('formatTotalEntriesLabel', () => {
  it('shows an exact count, a lower bound, or zero before data', () => {
    expect(formatTotalEntriesLabel({ total: 12, totalIsExact: true, hasMore: false })).toBe('12');
    expect(formatTotalEntriesLabel({ total: 5000, totalIsExact: false, hasMore: true })).toBe(
      'at least 5000'
    );
    expect(formatTotalEntriesLabel(undefined)).toBe('0');
  });
});

describe('getPaginationState', () => {
  it('hides pagination for a single page', () => {
    expect(getPaginationState({ total: 3, totalIsExact: true, hasMore: false }, 0)).toEqual({
      currentPage: 1,
      totalPages: 1,
      hasPreviousPage: false,
      hasNextPage: false,
      showPagination: false,
    });
  });

  it('counts pages when the total is exact', () => {
    expect(
      getPaginationState(
        { total: 2 * LOGS_PAGE_SIZE + 1, totalIsExact: true, hasMore: true },
        LOGS_PAGE_SIZE
      )
    ).toEqual({
      currentPage: 2,
      totalPages: 3,
      hasPreviousPage: true,
      hasNextPage: true,
      showPagination: true,
    });
  });

  it('has no page count when the total is a lower bound', () => {
    expect(
      getPaginationState({ total: LOGS_PAGE_SIZE, totalIsExact: false, hasMore: true }, 0)
    ).toMatchObject({ totalPages: null, hasNextPage: true, showPagination: true });
  });

  it('keeps Previous on a later page with no data yet', () => {
    expect(getPaginationState(undefined, LOGS_PAGE_SIZE)).toMatchObject({
      currentPage: 2,
      hasPreviousPage: true,
      hasNextPage: false,
      showPagination: true,
    });
  });
});

describe('logEntryRowIds', () => {
  const entry = (message: string, timestamp = '2026-12-04T21:00:00.000Z') => ({
    timestamp,
    level: 'info',
    component: 'server',
    message,
  });

  it('keeps existing ids when a newer entry arrives first', () => {
    const before = logEntryRowIds([entry('a'), entry('b')]);
    const after = logEntryRowIds([
      entry('new', '2026-12-04T21:00:01.000Z'),
      entry('a'),
      entry('b'),
    ]);
    expect(after.slice(1)).toEqual(before);
  });

  it('tells identical entries apart', () => {
    expect(new Set(logEntryRowIds([entry('same'), entry('same')])).size).toBe(2);
  });

  it('keeps the expanded group attached to its context when a repeat moves it first', () => {
    const warning = { ...entry('same'), level: 'warn' };
    const a = { ...warning, context: { session: 'a', data: [{ x: 1, y: 2 }] } };
    const b = { ...warning, context: { session: 'b', data: [{ x: 1, y: 2 }] } };
    const repeat = { ...warning, context: { data: [{ y: 2, x: 1 }], session: 'b' } };
    const groups = groupLogEntries([repeat, a, b]);
    expect(groups.map((group) => group.occurrences)).toEqual([[repeat, b], [a]]);
    expect(logEntryRowIds([repeat, a])).toEqual(logEntryRowIds([a, b]).reverse());
  });
});

describe('formatPageLabel', () => {
  it('includes the page count when known', () => {
    expect(formatPageLabel(2, 5)).toBe('Page 2 of 5');
    expect(formatPageLabel(2, null)).toBe('Page 2');
  });
});

it('groups interleaved repeats while preserving raw rows, session boundaries and time gaps', () => {
  const error = {
    level: 'error',
    timestamp: '2026-12-18T00:20:48.100Z',
    component: 'session',
    message: 'ACP prompt failed',
    context: { sessionId: 'one' },
  };
  const warn = { ...error, level: 'warn', message: 'Dispatch interrupted' };
  const earlier = { ...error, timestamp: '2026-12-18T00:20:48.000Z' };
  const other = { ...earlier, context: { sessionId: 'two' } };
  const old = { ...error, timestamp: '2026-12-18T00:18:11.100Z' };
  const groups = groupLogEntries([error, warn, earlier, other, old]);
  expect(groups.map((group) => group.occurrences)).toEqual([
    [error, earlier],
    [warn],
    [other],
    [old],
  ]);
});
