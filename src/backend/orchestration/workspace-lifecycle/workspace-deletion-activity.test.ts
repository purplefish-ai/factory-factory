import { expect, it, vi } from 'vitest';

const captureWorkspace = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/backend/services/agent-definition', () => ({ eventRunResults: { captureWorkspace } }));

import { createWorkspaceDeletionCapture } from './workspace-deletion.orchestrator';

const snapshot = {
  workspaceId: 'w1',
  projectId: 'p1',
  projectName: 'Example',
  name: 'Workspace',
  creationSource: 'MANUAL',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  originRunId: null,
  prs: [{ url: 'https://example.test/pr/1', number: 1, state: 'OPEN' }],
};

it('records the run result, then the activity snapshot, inside the delete transaction', async () => {
  const snapshotDeletedWorkspace = vi.fn().mockResolvedValue(undefined);
  const tx = {} as never;
  await createWorkspaceDeletionCapture({ snapshotDeletedWorkspace })(tx, snapshot);
  expect(captureWorkspace).toHaveBeenCalledExactlyOnceWith(
    tx,
    expect.objectContaining({ workspaceId: 'w1', projectId: 'p1', originRunId: null })
  );
  expect(snapshotDeletedWorkspace).toHaveBeenCalledExactlyOnceWith(tx, snapshot);
  expect(captureWorkspace).toHaveBeenCalledBefore(snapshotDeletedWorkspace);
});
