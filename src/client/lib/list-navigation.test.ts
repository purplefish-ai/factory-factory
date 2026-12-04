import { describe, expect, it } from 'vitest';
import { stepIndex } from './list-navigation';

describe('stepIndex', () => {
  it('returns -1 for an empty list', () => {
    expect(stepIndex(0, 0, 1, { wrap: true })).toBe(-1);
    expect(stepIndex(-1, 0, -1, { wrap: false })).toBe(-1);
  });

  it('enters a list with no selection from the end the step moves away from', () => {
    expect(stepIndex(-1, 3, 1, { wrap: true })).toBe(0);
    expect(stepIndex(-1, 3, -1, { wrap: true })).toBe(2);
    expect(stepIndex(-1, 3, 1, { wrap: false })).toBe(0);
    expect(stepIndex(-1, 3, -1, { wrap: false })).toBe(2);
  });

  it('cycles past either end when wrapping', () => {
    expect(stepIndex(2, 3, 1, { wrap: true })).toBe(0);
    expect(stepIndex(0, 3, -1, { wrap: true })).toBe(2);
    expect(stepIndex(1, 3, 1, { wrap: true })).toBe(2);
    expect(stepIndex(0, 1, 1, { wrap: true })).toBe(0);
  });

  it('stops at the ends without wrapping', () => {
    expect(stepIndex(2, 3, 1, { wrap: false })).toBe(2);
    expect(stepIndex(0, 3, -1, { wrap: false })).toBe(0);
    expect(stepIndex(1, 3, -1, { wrap: false })).toBe(0);
  });

  it('steps from the last item when the list shrank below the selection', () => {
    expect(stepIndex(3, 2, -1, { wrap: false })).toBe(0);
    expect(stepIndex(3, 2, 1, { wrap: false })).toBe(1);
    expect(stepIndex(3, 2, 1, { wrap: true })).toBe(0);
  });
});
