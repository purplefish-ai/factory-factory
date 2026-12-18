import { describe, expect, it } from 'vitest';
import { formatWakeResults } from './child-wake-tools';

describe('formatWakeResults', () => {
  it('reports each child with a plain-language outcome', () => {
    const text = formatWakeResults([
      { childWorkspaceId: 'a', name: 'Alpha', outcome: 'woken' },
      { childWorkspaceId: 'b', name: 'Beta', outcome: 'skipped_finished' },
      { childWorkspaceId: 'x', name: null, outcome: 'not_a_child' },
    ]);
    expect(text).toContain('- Alpha (id: a): woken');
    expect(text).toContain('- Beta (id: b): skipped (finished; name it in childWorkspaceIds');
    expect(text).toContain('- unknown (id: x): not an active child of this workspace');
  });

  it('says so when there are no children and reports a malformed response', () => {
    expect(formatWakeResults([])).toBe('No child workspaces.');
    expect(formatWakeResults({ nope: true })).toBe(
      'Error: unexpected response while waking child workspaces.'
    );
  });
});
