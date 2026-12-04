// @vitest-environment jsdom

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDate, formatDateTime, formatTime } from '@/client/lib/date-time';
import { Timestamp } from './timestamp';

const instant = '2026-11-04T10:23:45.678Z';

function render(element: ReactElement): HTMLTimeElement {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(element);
  const time = container.querySelector('time');
  if (!time) {
    throw new Error('Timestamp did not render a <time> element');
  }
  return time;
}

describe('Timestamp', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows recency with the exact moment as its title and machine-readable value', () => {
    vi.useFakeTimers({ now: Date.parse(instant) + 3 * 86_400_000 });
    const time = render(<Timestamp value={instant} format="relative" />);
    expect(time.textContent).toBe('3 days ago');
    expect(time.getAttribute('dateTime')).toBe(instant);
    expect(time.title).toBe(formatDateTime(instant, { precision: 'second' }));
  });

  it.each([
    { format: 'date' as const, text: formatDate(instant) },
    { format: 'datetime' as const, text: formatDateTime(instant) },
    { format: 'time' as const, text: formatTime(instant) },
  ])('formats a $format through the date library', ({ format, text }) => {
    const time = render(<Timestamp value={Date.parse(instant)} format={format} />);
    expect(time.textContent).toBe(text);
    expect(time.title).toBe(formatDateTime(instant, { precision: 'second' }));
  });

  it('omits the title when the text already has seconds, and lets callers replace it', () => {
    const precise = render(<Timestamp value={instant} format="datetime" precision="second" />);
    expect(precise.textContent).toBe(formatDateTime(instant, { precision: 'second' }));
    expect(precise.hasAttribute('title')).toBe(false);
    expect(render(<Timestamp value={instant} format="time" precision="second" />).textContent).toBe(
      formatTime(instant, { precision: 'second' })
    );
    expect(render(<Timestamp value={instant} format="date" title="Opened" />).title).toBe('Opened');
  });

  it('says the date is unknown without a machine value or title for an invalid input', () => {
    const time = render(<Timestamp value="not a date" format="relative" className="text-xs" />);
    expect(time.textContent).toBe('Unknown date');
    expect(time.hasAttribute('dateTime')).toBe(false);
    expect(time.hasAttribute('title')).toBe(false);
    expect(time.className).toBe('text-xs');
  });
});
