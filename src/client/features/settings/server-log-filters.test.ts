import { describe, expect, it } from 'vitest';
import {
  computeTimeRange,
  initialLogFilters,
  isRelativeTimeRange,
  type LogFilters,
  LogLevelFilterSchema,
  LOGS_PAGE_SIZE,
  LogTimeRangeSchema,
  logFiltersReducer,
  logsQueryInput,
  toMinute,
} from './server-log-filters';

const MINUTE = 29_000_000;
const onPage = (page: number): LogFilters => ({
  ...initialLogFilters(MINUTE),
  offset: page * LOGS_PAGE_SIZE,
});

describe('logFiltersReducer', () => {
  it('returns to the first page on every filter change', () => {
    const changes = [
      { type: 'search', search: 'boom' },
      { type: 'level', level: 'error' },
      { type: 'timeRange', timeRange: '60', minute: MINUTE },
      { type: 'sinceDate', date: new Date(2026, 9, 1) },
      { type: 'untilDate', date: new Date(2026, 9, 2) },
      { type: 'clearDates' },
    ] as const;
    for (const action of changes) {
      expect(logFiltersReducer(onPage(3), action).offset).toBe(0);
    }
  });

  it('keeps the page when the applied search is unchanged', () => {
    const state = { ...onPage(2), search: 'boom' };
    expect(logFiltersReducer(state, { type: 'search', search: 'boom' })).toBe(state);
  });

  it('pages by the page size and never before the first page', () => {
    expect(logFiltersReducer(onPage(1), { type: 'nextPage' }).offset).toBe(2 * LOGS_PAGE_SIZE);
    expect(logFiltersReducer(onPage(1), { type: 'previousPage' }).offset).toBe(0);
    expect(logFiltersReducer(onPage(0), { type: 'previousPage' }).offset).toBe(0);
  });

  it('switches to a custom range when a date is picked', () => {
    const since = new Date(2026, 9, 1);
    const next = logFiltersReducer(initialLogFilters(MINUTE), { type: 'sinceDate', date: since });
    expect(next).toMatchObject({ timeRange: 'custom', sinceDate: since, untilDate: undefined });
  });

  it('clears picked dates when leaving the custom range, and keeps them when choosing it', () => {
    const custom: LogFilters = {
      ...initialLogFilters(MINUTE),
      timeRange: 'custom',
      sinceDate: new Date(2026, 9, 1),
      untilDate: new Date(2026, 9, 2),
    };
    expect(
      logFiltersReducer(custom, { type: 'timeRange', timeRange: 'custom', minute: MINUTE })
    ).toMatchObject({ sinceDate: custom.sinceDate, untilDate: custom.untilDate });
    expect(
      logFiltersReducer(custom, { type: 'timeRange', timeRange: '15', minute: MINUTE + 5 })
    ).toMatchObject({
      timeRange: '15',
      sinceDate: undefined,
      untilDate: undefined,
      relativeMinute: MINUTE + 5,
    });
    expect(logFiltersReducer(custom, { type: 'clearDates' })).toMatchObject({
      timeRange: 'all',
      sinceDate: undefined,
      untilDate: undefined,
    });
  });

  it('ticks the relative clock without leaving the page, and ignores a tick in the same minute', () => {
    const state = onPage(2);
    expect(logFiltersReducer(state, { type: 'tick', minute: MINUTE })).toBe(state);
    expect(logFiltersReducer(state, { type: 'tick', minute: MINUTE + 1 })).toMatchObject({
      relativeMinute: MINUTE + 1,
      offset: 2 * LOGS_PAGE_SIZE,
    });
  });
});

describe('filter schemas', () => {
  it('accept only the offered values', () => {
    expect(LogLevelFilterSchema.safeParse('warn').success).toBe(true);
    expect(LogLevelFilterSchema.safeParse('fatal').success).toBe(false);
    expect(LogTimeRangeSchema.safeParse('360').success).toBe(true);
    expect(LogTimeRangeSchema.safeParse('7').success).toBe(false);
  });
});

describe('computeTimeRange', () => {
  it('has no bounds for all time', () => {
    expect(computeTimeRange('all', new Date(), new Date(), MINUTE)).toEqual({});
  });

  it('ends a relative range at the relative minute', () => {
    expect(computeTimeRange('60', undefined, undefined, MINUTE)).toEqual({
      since: new Date((MINUTE - 60) * 60_000).toISOString(),
    });
  });

  it('covers whole local days for a custom range', () => {
    const since = new Date(2026, 9, 1, 15, 30);
    const until = new Date(2026, 9, 2, 8, 0);
    expect(computeTimeRange('custom', since, until, MINUTE)).toEqual({
      since: new Date(2026, 9, 1).toISOString(),
      until: new Date(2026, 9, 2, 23, 59, 59, 999).toISOString(),
    });
    expect(computeTimeRange('custom', undefined, undefined, MINUTE)).toEqual({
      since: undefined,
      until: undefined,
    });
  });
});

describe('isRelativeTimeRange', () => {
  it('is true only for ranges measured back from now', () => {
    expect(isRelativeTimeRange('5')).toBe(true);
    expect(isRelativeTimeRange('all')).toBe(false);
    expect(isRelativeTimeRange('custom')).toBe(false);
  });
});

describe('logsQueryInput', () => {
  it('omits empty filters', () => {
    expect(logsQueryInput(initialLogFilters(MINUTE))).toEqual({
      search: undefined,
      level: undefined,
      since: undefined,
      until: undefined,
      limit: LOGS_PAGE_SIZE,
      offset: 0,
    });
  });

  it('passes the applied filters and page', () => {
    expect(
      logsQueryInput({
        ...onPage(1),
        search: 'boom',
        level: 'warn',
        timeRange: '5',
      })
    ).toEqual({
      search: 'boom',
      level: 'warn',
      since: new Date((MINUTE - 5) * 60_000).toISOString(),
      until: undefined,
      limit: LOGS_PAGE_SIZE,
      offset: LOGS_PAGE_SIZE,
    });
  });
});

describe('toMinute', () => {
  it('floors to whole minutes since the epoch', () => {
    expect(toMinute(Date.UTC(2026, 9, 27, 12, 34, 59, 999))).toBe(
      Date.UTC(2026, 9, 27, 12, 34) / 60_000
    );
  });
});
