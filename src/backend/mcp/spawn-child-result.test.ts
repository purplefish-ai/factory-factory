import { describe, expect, it } from 'vitest';
import { describeSpawnedChild } from './spawn-child-result';

describe('describeSpawnedChild', () => {
  it('reports only the workspace ID for a child that starts setting up at once', () => {
    expect(describeSpawnedChild({ workspaceId: 'ws-1', initQueuePosition: null })).toBe(
      'Child workspace created successfully. Workspace ID: ws-1'
    );
    expect(describeSpawnedChild({ workspaceId: 'ws-1' })).toBe(
      'Child workspace created successfully. Workspace ID: ws-1'
    );
  });

  it.each([
    [0, 'it is next'],
    [1, '1 workspace is ahead of it'],
    [3, '3 workspaces are ahead of it'],
  ])('reports a waiting child at position %i', (initQueuePosition, ahead) => {
    const text = describeSpawnedChild({ workspaceId: 'ws-1', initQueuePosition });
    expect(text).toContain('Workspace ID: ws-1');
    expect(text).toContain(`It is waiting to set up (${ahead})`);
  });

  it('does not trust a malformed result', () => {
    expect(describeSpawnedChild({ workspaceId: 7 })).toBe(
      'Child workspace created successfully. Workspace ID: unknown'
    );
  });
});
