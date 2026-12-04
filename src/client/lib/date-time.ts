/**
 * Shared local date presentation. Keep wire/storage dates in ISO format.
 * Components render dates with `Timestamp` (src/client/components/timestamp.tsx);
 * strings such as titles call these functions (factory/no-raw-date-format).
 */
import { formatDistanceStrict } from 'date-fns';

export type DateInput = Date | string | number | null | undefined;

export interface DateDisplayOptions {
  locale?: Intl.LocalesArgument;
  timeZone?: string;
}

interface DateTimeDisplayOptions extends DateDisplayOptions {
  /** Logs and detail tooltips include seconds; ordinary metadata uses minutes. */
  precision?: 'minute' | 'second';
}

function parseDate(value: DateInput): Date | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

type DatePrecision = 'date' | 'minute' | 'second' | 'time-minute' | 'time-second';
const MAX_FORMATTERS = 16;
const formatters = new Map<string, Intl.DateTimeFormat>();

function createFormatter(
  options: DateDisplayOptions,
  precision: DatePrecision
): Intl.DateTimeFormat {
  const timeOnly = precision === 'time-minute' || precision === 'time-second';
  return new Intl.DateTimeFormat(options.locale, {
    ...(timeOnly ? {} : ({ year: 'numeric', month: 'short', day: 'numeric' } as const)),
    ...(precision !== 'date' ? ({ hour: 'numeric', minute: '2-digit' } as const) : {}),
    ...(precision === 'second' || precision === 'time-second'
      ? ({ second: '2-digit' } as const)
      : {}),
    timeZone: options.timeZone,
  });
}

/** Cache explicit configurations, leaving browser defaults live when either option is omitted. */
function getFormatter(options: DateDisplayOptions, precision: DatePrecision): Intl.DateTimeFormat {
  const locale = options.locale;
  const localeStrings =
    locale === undefined ? [] : Array.isArray(locale) ? locale.map(String) : [String(locale)];
  if (localeStrings.length === 0 || options.timeZone === undefined) {
    return createFormatter(options, precision);
  }
  const locales = Intl.getCanonicalLocales(localeStrings);
  const key = JSON.stringify({
    locales,
    timeZone: options.timeZone,
    precision,
  });
  const cached = formatters.get(key);
  if (cached) {
    return cached;
  }
  // Unsupported preferences also fall back to the browser's current locale.
  if (Intl.DateTimeFormat.supportedLocalesOf(locales).length === 0) {
    return createFormatter(options, precision);
  }
  const formatter = createFormatter(options, precision);
  if (formatters.size >= MAX_FORMATTERS) {
    const oldest = formatters.keys().next().value;
    if (oldest !== undefined) {
      formatters.delete(oldest);
    }
  }
  formatters.set(key, formatter);
  return formatter;
}

/** The same calendar date for pickers, metadata and history, in the user's locale. */
export function formatDate(value: DateInput, options: DateDisplayOptions = {}): string {
  const date = parseDate(value);
  return date ? getFormatter(options, 'date').format(date) : 'Unknown date';
}

/** Browser locale and time zone by default; explicit options make tests deterministic. */
export function formatDateTime(value: DateInput, options: DateTimeDisplayOptions = {}): string {
  const date = parseDate(value);
  return date ? getFormatter(options, options.precision ?? 'minute').format(date) : 'Unknown date';
}

/** The time of day alone, for rows whose day is already clear (a transcript, today's processes). */
export function formatTime(value: DateInput, options: DateTimeDisplayOptions = {}): string {
  const date = parseDate(value);
  const precision = options.precision === 'second' ? 'time-second' : 'time-minute';
  return date ? getFormatter(options, precision).format(date) : 'Unknown time';
}

const NOW_WINDOW_MS = 5000;

/**
 * Distance from `now` with a suffix ("5 seconds ago", "3 days ago", "in 2 hours"),
 * or "now" within five seconds either way. The one relative-time wording in the
 * client; pair it with the absolute value (Timestamp's title does).
 */
export function formatRelativeTime(value: DateInput, now: Date | number = Date.now()): string {
  const date = parseDate(value);
  const reference = parseDate(now);
  if (!(date && reference)) {
    return 'Unknown date';
  }
  if (Math.abs(reference.getTime() - date.getTime()) <= NOW_WINDOW_MS) {
    return 'now';
  }
  return formatDistanceStrict(date, reference, { addSuffix: true });
}

/** Valid machine-readable time, including milliseconds; invalid dates omit the attribute. */
export function toDateTimeIso(value: DateInput): string | undefined {
  return parseDate(value)?.toISOString();
}
