import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openRegularFile } from '@/backend/lib/file-preview';
import { resolveWorkspaceFile } from './workspace-file-access';

describe('resolveWorkspaceFile for worktree paths', () => {
  let root: string;
  let worktree: string;
  const service = {
    findByIdWithProject: () => Promise.resolve(null),
    findWorktreeContext: (id: string) =>
      Promise.resolve(id === 'ws' ? { id, worktreePath: worktree, defaultBranch: 'main' } : null),
  } as unknown as Parameters<typeof resolveWorkspaceFile>[0];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'file-access-test-'));
    worktree = join(root, 'worktree');
    mkdirSync(join(worktree, 'src'), { recursive: true });
    writeFileSync(join(worktree, 'src', 'a.txt'), 'inside');
    writeFileSync(join(root, 'secret.txt'), 'outside');
    symlinkSync(join(worktree, 'src', 'a.txt'), join(worktree, 'latest.txt'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('resolves links inside the worktree to a canonical target under a worktree boundary', async () => {
    const file = await resolveWorkspaceFile(service, 'ws', 'latest.txt');
    const canonicalWorktree = realpathSync(worktree);

    expect(file).toMatchObject({
      fullPath: join(canonicalWorktree, 'src', 'a.txt'),
      displayPath: 'latest.txt',
      isTemporary: false,
      boundary: { root: canonicalWorktree },
    });
    const { handle } = await openRegularFile(file.fullPath, {
      withinDirectory: file.boundary?.root,
    });
    await handle.close();
  });

  it('refuses to open a link swapped in after the path was resolved', async () => {
    const file = await resolveWorkspaceFile(service, 'ws', 'src/a.txt');
    rmSync(join(worktree, 'src', 'a.txt'));
    symlinkSync(join(root, 'secret.txt'), join(worktree, 'src', 'a.txt'));

    await expect(
      openRegularFile(file.fullPath, { withinDirectory: file.boundary?.root })
    ).rejects.toThrow();
  });
});
