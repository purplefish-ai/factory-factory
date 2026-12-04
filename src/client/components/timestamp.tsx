import type { ComponentProps } from 'react';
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

function formatVisible(value: DateInput, format: TimestampFormat, precision: 'minute' | 'second') {
  switch (format) {
    case 'relative':
      return formatRelativeTime(value);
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
 * and, unless the text already says it, the full date and time to the second as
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
      {formatVisible(value, format, precision)}
    </time>
  );
}
