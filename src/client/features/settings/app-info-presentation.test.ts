import { describe, expect, it } from 'vitest';
import { formatPortLabel, getFrontendPortLabel } from './app-info-presentation';

describe('formatPortLabel', () => {
  it('shows a known port, or says how to detect a missing one', () => {
    expect(formatPortLabel(3001)).toBe('3001');
    expect(formatPortLabel(null)).toBe('(restart to detect)');
    expect(formatPortLabel(undefined, 'n/a')).toBe('n/a');
  });
});

describe('getFrontendPortLabel', () => {
  it('uses the explicit port, else the protocol default', () => {
    expect(getFrontendPortLabel({ port: '5173', protocol: 'http:' })).toBe('5173');
    expect(getFrontendPortLabel({ port: '', protocol: 'http:' })).toBe('80');
    expect(getFrontendPortLabel({ port: '', protocol: 'https:' })).toBe('443');
    expect(getFrontendPortLabel({ port: '', protocol: 'file:' })).toBe('(not available)');
  });
});
