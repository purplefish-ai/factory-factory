import { expect, it } from 'vitest';
import { isValidTimeZone } from './time-zone';

it('accepts IANA zone names and rejects offsets and unknown names', () => {
  expect(isValidTimeZone('Europe/London')).toBe(true);
  expect(isValidTimeZone('UTC')).toBe(true);
  expect(isValidTimeZone('+01:00')).toBe(false);
  expect(isValidTimeZone('-05:00')).toBe(false);
  expect(isValidTimeZone('Mars/Base')).toBe(false);
});
