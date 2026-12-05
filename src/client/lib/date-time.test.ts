import { describe, expect, it, vi } from 'vitest';
import {
  type DateDisplayOptions,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatTime,
  toDateTimeIso,
} from './date-time';

const instant = '2026-11-04T10:23:45.678Z';
const utc = { locale: 'en-US', timeZone: 'UTC' };

describe('client date and time presentation', () => {
  it('uses the same date and minute precision for dates from each transport', () => {
    for (const value of [instant, new Date(instant), Date.parse(instant)]) {
      expect(formatDateTime(value, utc)).toBe('Nov 4, 2026, 10:23 AM');
    }
  });

  it('keeps seconds for diagnostic dates while ISO attributes retain milliseconds', () => {
    expect(formatDateTime(instant, { ...utc, precision: 'second' })).toBe(
      'Nov 4, 2026, 10:23:45 AM'
    );
    expect(toDateTimeIso(instant)).toBe(instant);
  });

  it('honors the requested locale and time zone, including a different calendar day', () => {
    expect(formatDateTime(instant, { locale: 'en-GB', timeZone: 'America/New_York' })).toBe(
      '4 Nov 2026, 5:23'
    );
    expect(formatDate('2026-11-04T02:00:00Z', { ...utc, timeZone: 'America/Los_Angeles' })).toBe(
      'Nov 3, 2026'
    );
    expect(formatDate(instant, utc)).toBe('Nov 4, 2026');
    expect(formatDateTime(instant, { ...utc, timeZone: 'America/New_York' })).toBe(
      'Nov 4, 2026, 5:23 AM'
    );
    expect(formatDateTime(instant, { ...utc, locale: 'en-GB' })).toBe('4 Nov 2026, 10:23');
  });

  it('accepts Locale objects and ordered locale preferences in cached configurations', () => {
    expect(formatDateTime(instant, { ...utc, locale: new Intl.Locale('en-GB') })).toBe(
      '4 Nov 2026, 10:23'
    );
    expect(formatDateTime(instant, { ...utc, locale: ['en-US', 'en-GB'] })).toBe(
      'Nov 4, 2026, 10:23 AM'
    );
  });

  it.each([
    {},
    { locale: 'en-US' },
    { timeZone: 'UTC' },
    { locale: [] },
    { locale: 'zz-ZZ', timeZone: 'UTC' },
    { locale: ['zz-ZZ'], timeZone: 'UTC' },
  ])(
    'follows changing browser defaults when a display option falls back: %j',
    (options: DateDisplayOptions) => {
      const NativeDateTimeFormat = Intl.DateTimeFormat;
      let defaultLocale = 'en-US';
      let defaultTimeZone = 'UTC';
      const effectiveLocale = (locales: Intl.LocalesArgument | undefined) => {
        const requested =
          locales === undefined
            ? []
            : Array.isArray(locales)
              ? locales.map(String)
              : [String(locales)];
        return NativeDateTimeFormat.supportedLocalesOf(requested).length === 0
          ? defaultLocale
          : requested;
      };
      const dateTimeFormatMock = vi.spyOn(Intl, 'DateTimeFormat');
      dateTimeFormatMock.mockImplementation(
        function formatWithCurrentDefaults(locales, formatOptions) {
          return new NativeDateTimeFormat(effectiveLocale(locales), {
            ...formatOptions,
            timeZone: formatOptions?.timeZone ?? defaultTimeZone,
          });
        }
      );
      Object.defineProperty(Intl.DateTimeFormat, 'supportedLocalesOf', {
        value: NativeDateTimeFormat.supportedLocalesOf,
      });
      try {
        const first = formatDateTime(instant, options);
        defaultLocale = 'en-GB';
        defaultTimeZone = 'America/New_York';
        const next = formatDateTime(instant, options);
        expect(next).not.toBe(first);
        expect(next).toBe(
          new NativeDateTimeFormat(effectiveLocale(options.locale), {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZone: options.timeZone ?? defaultTimeZone,
          }).format(new Date(instant))
        );
      } finally {
        dateTimeFormatMock.mockRestore();
      }
    }
  );

  it('formats the time of day alone, with seconds on request', () => {
    expect(formatTime(instant, utc)).toBe('10:23 AM');
    expect(formatTime(instant, { ...utc, precision: 'second' })).toBe('10:23:45 AM');
    expect(formatTime(instant, { ...utc, locale: 'en-GB' })).toBe('10:23');
  });

  it.each([
    { offsetMs: -5000, expected: 'now' },
    { offsetMs: 0, expected: 'now' },
    { offsetMs: 5000, expected: 'now' },
    { offsetMs: 5001, expected: '5 seconds ago' },
    { offsetMs: 60_000, expected: '1 minute ago' },
    { offsetMs: 90 * 60_000, expected: '2 hours ago' },
    { offsetMs: 3 * 86_400_000, expected: '3 days ago' },
    { offsetMs: 59_499, expected: '59 seconds ago' },
    { offsetMs: 59_500, expected: '60 seconds ago' },
    { offsetMs: 89_999, expected: '1 minute ago' },
    { offsetMs: 90_000, expected: '2 minutes ago' },
    { offsetMs: 59 * 60_000 + 59_999, expected: '60 minutes ago' },
    { offsetMs: 90 * 60_000, expected: '2 hours ago' },
    { offsetMs: 86_399_999, expected: '24 hours ago' },
    { offsetMs: 86_400_000, expected: '1 day ago' },
    { offsetMs: 3 * 86_400_000, expected: '3 days ago' },
    { offsetMs: 29 * 86_400_000 + 43_199_999, expected: '29 days ago' },
    { offsetMs: 30 * 86_400_000 - 1, expected: '30 days ago' },
    { offsetMs: 30 * 86_400_000, expected: '1 month ago' },
    { offsetMs: 45 * 86_400_000, expected: '2 months ago' },
    { offsetMs: 344 * 86_400_000, expected: '11 months ago' },
    { offsetMs: 345 * 86_400_000, expected: '1 year ago' },
    { offsetMs: 400 * 86_400_000, expected: '1 year ago' },
    { offsetMs: 913 * 86_400_000, expected: '3 years ago' },
    { offsetMs: -6000, expected: 'in 6 seconds' },
    { offsetMs: -60_000, expected: 'in 1 minute' },
    { offsetMs: -2 * 3_600_000, expected: 'in 2 hours' },
    { offsetMs: -86_400_000, expected: 'in 1 day' },
    { offsetMs: -60 * 86_400_000, expected: 'in 2 months' },
    { offsetMs: -365 * 86_400_000, expected: 'in 1 year' },
  ])('describes a date $offsetMs ms before now as $expected', ({ offsetMs, expected }) => {
    // No change of offset between the dates, whatever the machine's time zone.
    vi.stubEnv('TZ', 'UTC');
    try {
      const now = Date.parse(instant);
      expect(formatRelativeTime(now - offsetMs, now)).toBe(expected);
      expect(formatRelativeTime(new Date(now - offsetMs).toISOString(), new Date(now))).toBe(
        expected
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('counts days, months and years in calendar time across a daylight-saving change', () => {
    // New York's clocks went forward an hour on 8 March 2026.
    const now = Date.parse('2026-03-09T12:00:00.000Z');
    const elapsed = 30 * 86_400_000 - 3_600_000;
    try {
      // Without a change, 29 days 23 hours reads as days.
      vi.stubEnv('TZ', 'UTC');
      expect(formatRelativeTime(now - elapsed, now)).toBe('30 days ago');
      // With the hour the clocks gained, it is 30 calendar days: a month.
      vi.stubEnv('TZ', 'America/New_York');
      expect(formatRelativeTime(now - elapsed, now)).toBe('1 month ago');
      expect(formatRelativeTime(now, now - elapsed)).toBe('in 1 month');
      // Hours and smaller units stay in elapsed time.
      expect(formatRelativeTime(now - 23 * 3_600_000, now)).toBe('23 hours ago');
      // Prague's offset until October 1891 had seconds (+00:57:44), and they
      // count: moving to +01:00 gained 2:16, so 30 days less 2:16 elapsed is
      // 30 calendar days, and a millisecond less is not.
      vi.stubEnv('TZ', 'Europe/Prague');
      const earlier = Date.parse('1891-09-01T00:00:00.000Z');
      const later = earlier + 30 * 86_400_000 - 136_000;
      expect(formatRelativeTime(earlier, later)).toBe('1 month ago');
      expect(formatRelativeTime(earlier, later - 1)).toBe('30 days ago');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([new Date(Number.NaN), Number.NaN, Infinity])(
    'describes any date as unknown against an invalid reference time %s',
    (now) => {
      expect(formatRelativeTime(instant, now)).toBe('Unknown date');
    }
  );

  it.each([null, undefined, '', 'not a date', new Date(Number.NaN), Number.NaN, Infinity])(
    'provides a readable fallback and omits invalid machine dates for %s',
    (value) => {
      expect(formatDate(value, utc)).toBe('Unknown date');
      expect(formatDateTime(value, utc)).toBe('Unknown date');
      expect(formatTime(value, utc)).toBe('Unknown time');
      expect(formatRelativeTime(value)).toBe('Unknown date');
      expect(toDateTimeIso(value)).toBeUndefined();
    }
  );

  it('keeps the Unix epoch valid and does not change Date inputs', () => {
    const date = new Date(instant);
    expect(toDateTimeIso(0)).toBe('1970-01-01T00:00:00.000Z');
    formatDateTime(date, utc);
    expect(date.toISOString()).toBe(instant);
  });
});
