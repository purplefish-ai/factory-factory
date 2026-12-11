import { describe, expect, it } from 'vitest';
import { isRuleOff } from './rule-fixtures';

describe('isRuleOff', () => {
  it.each(['off', 'allow', 0, ['off'], ['off', { option: true }], ['allow'], [0]])(
    'reads %j as off',
    (setting) => {
      expect(isRuleOff(setting)).toBe(true);
    }
  );

  it.each(['error', 'warn', 'deny', 1, 2, ['error', { option: true }], [2]])(
    'reads %j as on',
    (setting) => {
      expect(isRuleOff(setting)).toBe(false);
    }
  );

  it('rejects a setting that is not a severity', () => {
    expect(() => isRuleOff({ severity: 'off' })).toThrow();
  });
});
