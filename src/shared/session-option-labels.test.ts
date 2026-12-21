import { expect, it } from 'vitest';
import { formatEffortLabel, formatModelLabel } from './session-option-labels';

it.each(['GPT-6.3-Astra', '6.3 Astra', '6.3-Astra', undefined])(
  'shows the same short name for model label %s',
  (label) => {
    expect(formatModelLabel('gpt-6.3-astra', label)).toBe('6.3-Astra');
  }
);

it.each([
  ['gpt-6.3-astra', 'Custom model', 'Custom model'],
  ['gpt-6.3-astra', 'GPT-6.3-Astra (preview)', 'GPT-6.3-Astra (preview)'],
  ['custom-alias', 'GPT-6.3-Astra', 'GPT-6.3-Astra'],
  ['gpt-test', 'gpt-test', 'gpt-test'],
  ['sonnet', 'Sonnet 5', 'Sonnet 5'],
  ['default', 'Default — Opus 4.8 (1M)', 'Default — Opus 4.8 (1M)'],
])('preserves descriptive model labels for %s', (value, label, expected) => {
  expect(formatModelLabel(value, label)).toBe(expected);
});

it.each([
  ['high', 'high', 'High'],
  ['high', 'High', 'High'],
  ['xhigh', 'Xhigh', 'Extra High'],
  ['extra_high', undefined, 'Extra High'],
  ['custom', 'Provider-defined effort', 'Provider-defined effort'],
])('formats effort %s with label %s', (value, label, expected) => {
  expect(formatEffortLabel(value, label)).toBe(expected);
});
