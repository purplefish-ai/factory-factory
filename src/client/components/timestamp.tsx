import type { ComponentProps } from 'react';
import { useNow } from '@/client/hooks/use-now';
import {
  type DateInput,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatTime,
  toDateTimeIso,
} from '@/client/lib/date-time';

export type TimestampFormat = 'relative' | 'date' | 'datetime' | 'time';

export interface TimestampProps extends Omit<ComponentProps<'time'>, 'dateTime' | 'children'> {
  value: DateInput;
  /**
   * `relative` for recency in lists ("3 days ago"), `date` for a calendar day,
   * `datetime` for an absolute moment and `time` for the time of day alone.
   */
  format: TimestampFormat;
  /** Seconds for diagnostics such as processes; `datetime` and `time` only. */
  precision?: 'minute' | 'second';
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How often a relative label can change: seconds, then minutes, then hours. */
function relativeResolution(value: Date | undefined, now: number) {
  const age = value ? Math.abs(now - value.getTime()) : Number.POSITIVE_INFINITY;
  if (age < MINUTE) {
    return SECOND;
  }
  if (age < HOUR) {
    return 30 * SECOND;
  }
  return age < 24 * HOUR ? 5 * MINUTE : HOUR;
}

/** Re-renders from the shared clock, only as often as its label can change. */
function RelativeText({ value }: { value: DateInput }) {
  const date = toDateTimeIso(value);
  const now = useNow(relativeResolution(date ? new Date(date) : undefined, Date.now()));
  return formatRelativeTime(value, now);
}

function formatAbsolute(
  value: DateInput,
  format: Exclude<TimestampFormat, 'relative'>,
  precision: 'minute' | 'second'
) {
  switch (format) {
    case 'date':
      return formatDate(value);
    case 'datetime':
      return formatDateTime(value, { precision });
    case 'time':
      return formatTime(value, { precision });
  }
}

/**
 * The one way to show a date: a `<time>` element with the machine-readable
 * value, the text from `src/client/lib/date-time.ts` in the browser's locale
 * (a relative label keeps itself current from one shared clock) and, unless the text already says it, the full date and time to the second as
 * its title, so a relative or short value can be read exactly on hover. Pass
 * `title` to replace it. Strings that are not rendered (titles, toasts) call the
 * library functions directly.
 */
export function Timestamp({
  value,
  format,
  precision = 'minute',
  title,
  ...props
}: TimestampProps) {
  const dateTime = toDateTimeIso(value);
  const fullTitle =
    dateTime && !(format === 'datetime' && precision === 'second')
      ? formatDateTime(value, { precision: 'second' })
      : undefined;
  return (
    <time {...props} dateTime={dateTime} title={title ?? fullTitle}>
      {format === 'relative' ? (
        <RelativeText value={value} />
      ) : (
        formatAbsolute(value, format, precision)
      )}
    </time>
  );
}
