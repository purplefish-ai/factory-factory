/** Time zone helpers and prompt-gap blocks (an estimate of engaged time, not presence). */

export interface Block {
  start: number;
  end: number;
  prompts: number;
  /** Estimated minutes: span between first and last prompt plus a tail for the last one. */
  minutes: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function localParts(ms: number, timeZone: string) {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(ms))) {
    parts[part.type] = part.value;
  }
  return parts;
}

export function assertValidTimeZone(timeZone: string): void {
  formatterFor(timeZone);
}

export function localDay(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

export function localDayWithWeekday(ms: number, timeZone: string): string {
  return `${localParts(ms, timeZone).weekday} ${localDay(ms, timeZone)}`;
}

export function localTime(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone);
  return `${p.hour}:${p.minute}`;
}

export function localDateTime(ms: number, timeZone: string): string {
  return `${localDay(ms, timeZone)} ${localTime(ms, timeZone)}`;
}

function offsetMs(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second)
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of the first instant of `YYYY-MM-DD` in `timeZone` (handles zones that skip midnight). */
export function startOfLocalDay(date: string, timeZone: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!match) {
    throw new Error(`Expected a YYYY-MM-DD date, got "${date}"`);
  }
  const guess = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(guess).toISOString().slice(0, 10) !== date) {
    throw new Error(`"${date}" is not a real calendar date`);
  }
  let result = guess - offsetMs(guess, timeZone);
  result = guess - offsetMs(result, timeZone);
  // If the offset changes at midnight the result can land on the previous day: step forward.
  for (let step = 0; step < 48 && localDay(result, timeZone) < date; step += 1) {
    result += 30 * 60_000;
  }
  for (let step = 0; step < 48 && localDay(result - 30 * 60_000, timeZone) >= date; step += 1) {
    result -= 30 * 60_000;
  }
  return result;
}

/** The first instant of the local day after the one containing `ms`. */
export function startOfNextLocalDay(ms: number, timeZone: string): number {
  const day = localDay(ms, timeZone);
  const [year, month, date] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + 1));
  return startOfLocalDay(next.toISOString().slice(0, 10), timeZone);
}

/** Groups prompt times into blocks separated by gaps longer than `gapMinutes`. */
export function buildBlocks(times: number[], gapMinutes: number, tailMinutes: number): Block[] {
  const sorted = [...times].sort((a, b) => a - b);
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (const at of sorted) {
    if (current && at - current.end <= gapMinutes * 60_000) {
      current.end = at;
      current.prompts += 1;
    } else {
      current = { start: at, end: at, prompts: 1, minutes: 0 };
      blocks.push(current);
    }
  }
  for (const block of blocks) {
    block.minutes = (block.end - block.start) / 60_000 + tailMinutes;
  }
  return blocks;
}

export function totalMinutes(blocks: Block[]): number {
  return Math.round(blocks.reduce((sum, block) => sum + block.minutes, 0));
}
