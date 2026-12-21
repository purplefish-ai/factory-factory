/**
 * Time-zone arithmetic for activity reports: local days (DST-safe) and estimated active time.
 * Pure functions; no database or clock.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The local calendar date (`YYYY-MM-DD`) of an instant in a zone. */
export function localDateKey(ms: number, timeZone: string): string {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const DAY_MS = 86_400_000;

/**
 * The first instant of a local date: midnight, or the first moment after it when a DST change
 * skips midnight. Found by bisection on the monotonic local date, so it holds in every zone.
 */
export function startOfLocalDay(dateKey: string, timeZone: string): number {
  const [year = 0, month = 1, day = 1] = dateKey.split('-').map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  // Offsets range over -12h to +14h, so the local midnight lies inside this span.
  let low = utcMidnight - 15 * 3_600_000;
  let high = utcMidnight + 15 * 3_600_000;
  // Invariant: localDateKey(low) < dateKey <= localDateKey(high).
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (localDateKey(middle, timeZone) >= dateKey) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return high;
}

/** The next calendar date after `dateKey`. */
export function nextDateKey(dateKey: string): string {
  const [year = 0, month = 1, day = 1] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

export interface ActivityWindow {
  start: number;
  end: number;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** ISO 8601 with a time and an explicit `Z` or offset, so the instant never depends on the server's zone. */
const TIMESTAMP_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** A real calendar date such as 2026-12-14, not 2026-02-30. */
export function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    DATE_ONLY.test(value) &&
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

/** True for a calendar date or an ISO timestamp with an offset; anything else is rejected. */
export function isWindowBound(value: string): boolean {
  return (
    isCalendarDate(value) || (TIMESTAMP_WITH_OFFSET.test(value) && !Number.isNaN(Date.parse(value)))
  );
}

/** A bound is a local date (midnight in the zone) or an ISO timestamp with an offset; else NaN. */
export function parseBound(value: string, timeZone: string): number {
  if (isCalendarDate(value)) {
    return startOfLocalDay(value, timeZone);
  }
  return TIMESTAMP_WITH_OFFSET.test(value) ? Date.parse(value) : Number.NaN;
}

export function parseWindow(
  since: string,
  until: string,
  timeZone: string,
  maxDays: number
): ActivityWindow | { error: string } {
  const start = parseBound(since, timeZone);
  const end = parseBound(until, timeZone);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return { error: 'Invalid since or until.' };
  }
  if (end <= start) {
    return { error: 'until must be after since.' };
  }
  if (end - start > maxDays * DAY_MS + DAY_MS / 24) {
    return { error: `The window may span at most ${maxDays} days.` };
  }
  return { start, end };
}

/** The local dates a window touches, in order. */
export function localDaysIn(window: ActivityWindow, timeZone: string): string[] {
  const days: string[] = [];
  let key = localDateKey(window.start, timeZone);
  const last = localDateKey(window.end - 1, timeZone);
  while (key <= last && days.length < 400) {
    days.push(key);
    key = nextDateKey(key);
  }
  return days;
}

/** Prompts closer together than this belong to one stretch of work. */
export const ACTIVE_GAP_MS = 30 * 60_000;
/** Credited after the last prompt of a stretch. */
export const ACTIVE_TAIL_MS = 5 * 60_000;

export interface ActiveBlock {
  start: number;
  end: number;
}

/**
 * Estimated stretches of human activity from prompt timestamps (sorted or not): consecutive
 * prompts within the gap form a block; each block ends a fixed tail after its last prompt.
 * It cannot tell reviewing from waiting from being away, so it is an estimate only.
 */
export function activeBlocks(timestamps: number[]): ActiveBlock[] {
  const sorted = [...timestamps].sort((a, b) => a - b);
  const blocks: ActiveBlock[] = [];
  for (const at of sorted) {
    const last = blocks.at(-1);
    if (last && at - (last.end - ACTIVE_TAIL_MS) <= ACTIVE_GAP_MS) {
      last.end = at + ACTIVE_TAIL_MS;
    } else {
      blocks.push({ start: at, end: at + ACTIVE_TAIL_MS });
    }
  }
  return blocks;
}

/** Splits blocks at local midnight and sums whole minutes per local date. Clipped to the window. */
export function minutesByDay(
  blocks: ActiveBlock[],
  timeZone: string,
  window: ActivityWindow
): Map<string, number> {
  const ms = new Map<string, number>();
  for (const block of blocks) {
    let cursor = Math.max(block.start, window.start);
    const end = Math.min(block.end, window.end);
    while (cursor < end) {
      const key = localDateKey(cursor, timeZone);
      const dayEnd = Math.min(end, startOfLocalDay(nextDateKey(key), timeZone));
      ms.set(key, (ms.get(key) ?? 0) + (dayEnd - cursor));
      cursor = dayEnd;
    }
  }
  return new Map([...ms].map(([key, value]) => [key, Math.round(value / 60_000)]));
}

export class ActivityWindowError extends Error {
  override readonly name = 'ActivityWindowError';
}

/** Resolves and validates a tool window; throws `ActivityWindowError` with a message for the caller. */
export function resolveWindow(
  since: string,
  until: string,
  timeZone: string,
  maxDays: number
): ActivityWindow {
  const window = parseWindow(since, until, timeZone, maxDays);
  if ('error' in window) {
    throw new ActivityWindowError(window.error);
  }
  return window;
}

/** Characters (code points), not UTF-16 units, so a cut never splits an emoji. */
export function truncateChars(text: string, max: number): { text: string; cut: boolean } {
  const chars = Array.from(text);
  return chars.length > max
    ? { text: chars.slice(0, max).join(''), cut: true }
    : { text, cut: false };
}
