import { z } from 'zod';

/**
 * The server logs page's filters and page offset as one pure reducer: every
 * filter change returns to the first page, and relative time ranges move with
 * a minute clock the caller ticks.
 */

export const LOGS_PAGE_SIZE = 200;

export const LogLevelFilterSchema = z.enum(['all', 'error', 'warn', 'info', 'debug']);
export type LogLevelFilter = z.infer<typeof LogLevelFilterSchema>;

export const LOG_LEVEL_OPTIONS: ReadonlyArray<{ value: LogLevelFilter; label: string }> = [
  { value: 'all', label: 'All levels' },
  { value: 'error', label: 'Error' },
  { value: 'warn', label: 'Warn' },
  { value: 'info', label: 'Info' },
  { value: 'debug', label: 'Debug' },
];

/** `all`, a number of minutes before now, or `custom` for the date pickers. */
export const LogTimeRangeSchema = z.enum(['all', '5', '15', '60', '360', '1440', 'custom']);
export type LogTimeRange = z.infer<typeof LogTimeRangeSchema>;

export const LOG_TIME_RANGE_OPTIONS: ReadonlyArray<{ value: LogTimeRange; label: string }> = [
  { value: 'all', label: 'All time' },
  { value: '5', label: 'Last 5 minutes' },
  { value: '15', label: 'Last 15 minutes' },
  { value: '60', label: 'Last hour' },
  { value: '360', label: 'Last 6 hours' },
  { value: '1440', label: 'Last 24 hours' },
  { value: 'custom', label: 'Custom range' },
];

export interface LogFilters {
  /** The applied (debounced) search text. */
  search: string;
  level: LogLevelFilter;
  timeRange: LogTimeRange;
  sinceDate: Date | undefined;
  untilDate: Date | undefined;
  offset: number;
  /** Minutes since the epoch that relative ranges end at. */
  relativeMinute: number;
}

export type LogFiltersAction =
  | { type: 'search'; search: string }
  | { type: 'level'; level: LogLevelFilter }
  | { type: 'timeRange'; timeRange: LogTimeRange; minute: number }
  | { type: 'sinceDate'; date: Date | undefined }
  | { type: 'untilDate'; date: Date | undefined }
  | { type: 'clearDates' }
  | { type: 'tick'; minute: number }
  | { type: 'previousPage' }
  | { type: 'nextPage' };

export function toMinute(now: number): number {
  return Math.floor(now / 60_000);
}

export function initialLogFilters(minute: number): LogFilters {
  return {
    search: '',
    level: 'all',
    timeRange: 'all',
    sinceDate: undefined,
    untilDate: undefined,
    offset: 0,
    relativeMinute: minute,
  };
}

export function logFiltersReducer(state: LogFilters, action: LogFiltersAction): LogFilters {
  switch (action.type) {
    case 'search':
      return state.search === action.search
        ? state
        : { ...state, search: action.search, offset: 0 };
    case 'level':
      return { ...state, level: action.level, offset: 0 };
    case 'timeRange':
      return {
        ...state,
        timeRange: action.timeRange,
        relativeMinute: action.minute,
        ...(action.timeRange === 'custom' ? {} : { sinceDate: undefined, untilDate: undefined }),
        offset: 0,
      };
    case 'sinceDate':
      return { ...state, sinceDate: action.date, timeRange: 'custom', offset: 0 };
    case 'untilDate':
      return { ...state, untilDate: action.date, timeRange: 'custom', offset: 0 };
    case 'clearDates':
      return { ...state, sinceDate: undefined, untilDate: undefined, timeRange: 'all', offset: 0 };
    case 'tick':
      return state.relativeMinute === action.minute
        ? state
        : { ...state, relativeMinute: action.minute };
    case 'previousPage':
      return { ...state, offset: Math.max(0, state.offset - LOGS_PAGE_SIZE) };
    case 'nextPage':
      return { ...state, offset: state.offset + LOGS_PAGE_SIZE };
  }
}

const DATE_INPUT_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The `YYYY-MM-DD` value of a date input for the local calendar day of `date`. */
export function toDateInputValue(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Local midnight on the day a date input's value names, as the custom range
 * reads whole local days; undefined for the empty value an unfinished or
 * cleared input reports.
 */
export function parseDateInputValue(value: string): Date | undefined {
  const match = DATE_INPUT_VALUE.exec(value);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  // `new Date` reads years 0-99 as 1900-1999.
  date.setFullYear(year);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : undefined;
}

/** The earliest day the custom range's date inputs offer. */
export const EARLIEST_LOG_DAY = new Date(1970, 0, 1);

/**
 * Whether the custom range applies `day` (local midnight): from
 * `EARLIEST_LOG_DAY` to today, as the date inputs' picker offers.
 */
export function isLogDayInRange(day: Date, now: Date): boolean {
  return day >= EARLIEST_LOG_DAY && day <= now;
}

/** Whether the range moves with the clock, so the page must tick it. */
export function isRelativeTimeRange(timeRange: LogTimeRange): boolean {
  return timeRange !== 'all' && timeRange !== 'custom';
}

/**
 * The ISO bounds for a range: a custom range covers whole local days, a
 * relative one ends at `relativeMinute`.
 */
export function computeTimeRange(
  timeRange: LogTimeRange,
  sinceDate: Date | undefined,
  untilDate: Date | undefined,
  relativeMinute: number
): { since?: string; until?: string } {
  if (timeRange === 'custom') {
    return {
      since: sinceDate
        ? new Date(sinceDate.getFullYear(), sinceDate.getMonth(), sinceDate.getDate()).toISOString()
        : undefined,
      until: untilDate
        ? new Date(
            untilDate.getFullYear(),
            untilDate.getMonth(),
            untilDate.getDate(),
            23,
            59,
            59,
            999
          ).toISOString()
        : undefined,
    };
  }
  if (timeRange !== 'all') {
    return {
      since: new Date((relativeMinute - Number.parseInt(timeRange, 10)) * 60_000).toISOString(),
    };
  }
  return {};
}

/** The `admin.getLogs` input for the current filters. */
export function logsQueryInput(filters: LogFilters) {
  const { since, until } = computeTimeRange(
    filters.timeRange,
    filters.sinceDate,
    filters.untilDate,
    filters.relativeMinute
  );
  return {
    search: filters.search || undefined,
    level: filters.level === 'all' ? undefined : filters.level,
    since,
    until,
    limit: LOGS_PAGE_SIZE,
    offset: filters.offset,
  };
}
