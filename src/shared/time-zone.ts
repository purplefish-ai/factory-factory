import { z } from 'zod';

export function isValidTimeZone(value: string): boolean {
  // Intl also accepts fixed offsets such as +01:00; the setting is an IANA zone name.
  if (/^[+-]/.test(value)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The zone this process runs in; the fallback when the user has not chosen one. */
export function serverTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** An IANA zone name such as `Europe/London`; null clears the setting. */
export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, 'Unknown time zone')
  .nullable();
