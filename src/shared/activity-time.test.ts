import { describe, expect, it } from 'vitest';
import {
  activeBlocks,
  isWindowBound,
  parseBound,
  localDateKey,
  localDaysIn,
  minutesByDay,
  parseWindow,
  startOfLocalDay,
} from './activity-time';

const MIN = 60_000;
const LONDON = 'Europe/London';
const NEW_YORK = 'America/New_York';

describe('local days', () => {
  it('puts an instant on the local date of the zone', () => {
    const at = Date.parse('2026-12-16T23:30:00Z');
    expect(localDateKey(at, 'UTC')).toBe('2026-12-16');
    expect(localDateKey(at, 'Asia/Tokyo')).toBe('2026-12-17');
    expect(localDateKey(at, 'America/Los_Angeles')).toBe('2026-12-16');
  });

  it('finds local midnight in winter and summer time', () => {
    expect(new Date(startOfLocalDay('2026-12-10', LONDON)).toISOString()).toBe(
      '2026-12-10T00:00:00.000Z'
    );
    expect(new Date(startOfLocalDay('2026-07-10', LONDON)).toISOString()).toBe(
      '2026-07-09T23:00:00.000Z'
    );
  });

  it('has a 23-hour day when clocks go forward and a 25-hour day when they go back', () => {
    // US: 2026-03-08 spring forward, 2026-11-01 fall back.
    const hours = (day: string, next: string) =>
      (startOfLocalDay(next, NEW_YORK) - startOfLocalDay(day, NEW_YORK)) / (60 * MIN);
    expect(hours('2026-03-08', '2026-03-09')).toBe(23);
    expect(hours('2026-11-01', '2026-11-02')).toBe(25);
    expect(hours('2026-03-07', '2026-03-08')).toBe(24);
  });

  it('starts a day after a midnight that DST skips', () => {
    // Sao Paulo skipped midnight in 2018: 2018-11-04 began at 01:00 local (-02:00 → 03:00Z).
    expect(new Date(startOfLocalDay('2018-11-04', 'America/Sao_Paulo')).toISOString()).toBe(
      '2018-11-04T03:00:00.000Z'
    );
  });

  it('lists the local days of a window, including DST days', () => {
    const window = {
      start: startOfLocalDay('2026-03-07', NEW_YORK),
      end: startOfLocalDay('2026-03-10', NEW_YORK),
    };
    expect(localDaysIn(window, NEW_YORK)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('requires a date or a timestamp with an offset', () => {
    for (const value of [
      '2026-12-14',
      '2026-12-14T09:00Z',
      '2026-12-14T09:00:00+01:00',
      '2026-12-14T09:00:00.5Z',
    ]) {
      expect(isWindowBound(value)).toBe(true);
    }
    for (const value of [
      '2026-12-14T09:00',
      '2026-12-14T09:00:00',
      'December 14',
      '2026-02-30',
      '14 Dec 2026 09:00 UTC',
    ]) {
      expect(isWindowBound(value)).toBe(false);
      expect(parseBound(value, 'UTC')).toBeNaN();
    }
  });

  it('parses dates as local midnight and timestamps as they are, and rejects bad windows', () => {
    expect(parseWindow('2026-12-01', '2026-12-08', NEW_YORK, 92)).toEqual({
      start: Date.parse('2026-12-01T05:00:00Z'),
      end: Date.parse('2026-12-08T05:00:00Z'),
    });
    expect(parseWindow('2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z', NEW_YORK, 92)).toEqual({
      start: Date.parse('2026-12-01T10:00:00Z'),
      end: Date.parse('2026-12-02T10:00:00Z'),
    });
    expect(parseWindow('2026-12-08', '2026-12-01', 'UTC', 92)).toHaveProperty('error');
    expect(parseWindow('2026-01-01', '2026-06-01', 'UTC', 92)).toHaveProperty('error');
  });
});

describe('estimated active time', () => {
  const t = (minutes: number) => Date.parse('2026-12-10T09:00:00Z') + minutes * MIN;

  it('joins prompts at most 30 minutes apart and credits a 5 minute tail', () => {
    expect(activeBlocks([t(0), t(10), t(40)])).toEqual([{ start: t(0), end: t(45) }]);
    expect(activeBlocks([t(0), t(31)])).toEqual([
      { start: t(0), end: t(5) },
      { start: t(31), end: t(36) },
    ]);
    expect(activeBlocks([t(31), t(0)])).toHaveLength(2);
  });

  it('splits a block at local midnight', () => {
    const start = Date.parse('2026-12-10T23:50:00Z');
    const blocks = activeBlocks([start, start + 20 * MIN]);
    const window = {
      start: startOfLocalDay('2026-12-10', LONDON),
      end: startOfLocalDay('2026-12-12', LONDON),
    };
    // 23:50 to 00:15 local: 10 minutes before midnight, 15 after.
    expect([...minutesByDay(blocks, LONDON, window)]).toEqual([
      ['2026-12-10', 10],
      ['2026-12-11', 15],
    ]);
  });

  it('clips blocks to the window', () => {
    const window = { start: t(2), end: t(4) };
    expect([...minutesByDay(activeBlocks([t(0)]), 'UTC', window)]).toEqual([['2026-12-10', 2]]);
  });
});
