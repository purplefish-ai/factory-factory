import { describe, expect, it } from 'vitest';
import { countWorkspacesAhead, formatQueuePositionShort } from './workspace-init-queue-copy';

describe('provisioning queue wording', () => {
  it.each([
    [0, 'next'],
    [1, '1 ahead'],
    [4, '4 ahead'],
  ])('formats position %i as %s', (position, text) => {
    expect(formatQueuePositionShort(position)).toBe(text);
  });

  it('agrees the verb with the count', () => {
    expect(countWorkspacesAhead(1)).toBe('1 workspace is');
    expect(countWorkspacesAhead(3)).toBe('3 workspaces are');
  });
});
