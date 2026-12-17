import { describe, expect, it } from 'vitest';
import { getUsageColorClass } from './usage-stats-utils';

describe('usage colors', () => {
  it.each([
    [null, 'text-muted-foreground'],
    [79, 'text-muted-foreground'],
    [80, 'text-warning'],
    [94, 'text-warning'],
    [95, 'text-destructive'],
  ])('uses shared warning thresholds at %s percent', (percent, expected) => {
    expect(getUsageColorClass(percent)).toBe(expected);
  });
  it('allows callers to override the warning class', () => {
    expect(getUsageColorClass(85, 'text-info')).toBe('text-info');
  });
});
