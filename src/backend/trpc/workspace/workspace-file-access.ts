import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { TRPCError } from '@trpc/server';
import { isPathSafe } from '@/backend/lib/file-helpers';
import {
  getWorkspaceWithWorktreeOrThrow,
  getWorkspaceWorktreeContextOrThrow,
  type WorkspaceDataService,
} from './workspace-helpers';

/** Rechecked against the opened descriptor before and after its bytes are used. */
export interface FileBoundary {
  root: string;
  validate: (stats: Stats) => Promise<void>;
}

/** A file the viewer may read: a worktree-relative path or an absolute `/tmp` path. */
export interface ResolvedWorkspaceFile {
  fullPath: string;
  /** The path as the viewer named it; its extension picks the language and image type. */
  displayPath: string;
  boundary?: FileBoundary;
  /** Reading it should go through {@link toTemporaryFileError}. */
  isTemporary: boolean;
}

const invalidPath = () => new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid file path' });

/** A vanished temporary file is NOT_FOUND; a symlink swapped in is an invalid path. */
export function toTemporaryFileError(error: unknown): unknown {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return new TRPCError({ code: 'NOT_FOUND', message: 'File no longer exists' });
  }
  if (error instanceof Error && 'code' in error && error.code === 'ELOOP') {
    return invalidPath();
  }
  return error;
}

async function resolveTemporaryFile(filePath: string): Promise<ResolvedWorkspaceFile> {
  if (
    (process.platform !== 'darwin' && process.platform !== 'linux') ||
    filePath.includes('\0') ||
    filePath.split('/').includes('..')
  ) {
    throw invalidPath();
  }

  const tempRoot = '/tmp';
  const canonicalRoot = await realpath(tempRoot);
  // The path is absolute and has no `..` segments, so resolving only normalizes it.
  const resolvedPath = path.resolve(filePath);
  // On macOS /tmp links to /private/tmp; accept the path under either name.
  const rootPrefix = resolvedPath.startsWith(`${canonicalRoot}/`)
    ? `${canonicalRoot}/`
    : `${tempRoot}/`;
  if (!resolvedPath.startsWith(rootPrefix)) {
    throw invalidPath();
  }
  const linkedPath = resolvedPath;

  let canonicalPath: string;
  try {
    canonicalPath = await realpath(linkedPath);
  } catch (error) {
    throw toTemporaryFileError(error);
  }
  if (!canonicalPath.startsWith(`${canonicalRoot}/`)) {
    throw invalidPath();
  }
  return {
    fullPath: canonicalPath,
    displayPath: linkedPath,
    isTemporary: true,
    boundary: {
      root: canonicalRoot,
      async validate(opened) {
        // Check both the linked path and the opened inode when validating the read.
        if ((await realpath(linkedPath)) !== canonicalPath) {
          throw invalidPath();
        }
        const current = await stat(canonicalPath);
        if (
          current.dev !== opened.dev ||
          current.ino !== opened.ino ||
          (await realpath(linkedPath)) !== canonicalPath
        ) {
          throw invalidPath();
        }
      },
    },
  };
}

/** Resolve a path the file viewer may open, or throw a TRPCError-compatible error. */
export async function resolveWorkspaceFile(
  workspaceDataService: WorkspaceDataService,
  workspaceId: string,
  filePath: string
): Promise<ResolvedWorkspaceFile> {
  if (filePath.startsWith('/')) {
    await getWorkspaceWorktreeContextOrThrow(workspaceDataService, workspaceId);
    return resolveTemporaryFile(filePath);
  }

  const { worktreePath } = await getWorkspaceWithWorktreeOrThrow(workspaceDataService, workspaceId);
  // isPathSafe also resolves symlinks; the prefix check keeps the joined path in the worktree.
  const worktreeRoot = path.resolve(worktreePath);
  const fullPath = path.resolve(worktreeRoot, filePath);
  if (
    !fullPath.startsWith(`${worktreeRoot}${path.sep}`) ||
    !(await isPathSafe(worktreePath, filePath))
  ) {
    throw new Error('Invalid file path');
  }
  return {
    fullPath,
    displayPath: filePath,
    isTemporary: false,
  };
}
