import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import type { CorsConfig } from '@/backend/services/config.service';
import { sendTestRequest } from '@/backend/testing/http-test-utils';
import {
  WORKSPACE_FILE_DOWNLOAD_ROUTE,
  workspaceFileDownloadUrl,
} from '@/shared/workspace-file-download';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createWorkspaceFileDownloadRouter } from './workspace-file-download.router';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const WORKSPACE_ID = 'ws-1';
const BINARY = Buffer.from([0x00, 0x01, 0xff, 0x00, 0x7f, 0x80, 0x00]);

describe('workspace file download endpoint', () => {
  let root: string;
  let worktree: string;
  let app: express.Express;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'file-download-test-'));
    worktree = join(root, 'worktree');
    mkdirSync(join(worktree, 'build'), { recursive: true });
    writeFileSync(join(worktree, 'build', 'app.bin'), BINARY);
    writeFileSync(join(worktree, 'empty.dat'), '');
    writeFileSync(join(root, 'secret.txt'), 'outside the worktree');
    symlinkSync(join(root, 'secret.txt'), join(worktree, 'escape.txt'));

    app = express();
    app.use(
      WORKSPACE_FILE_DOWNLOAD_ROUTE,
      createWorkspaceFileDownloadRouter(
        unsafeCoerce<AppContext>({
          services: {
            createLogger: () => ({ debug: () => undefined }),
            configService: {
              getCorsConfig: (): CorsConfig => ({ allowedOrigins: [ALLOWED_ORIGIN] }),
              getBackendHost: () => undefined,
            },
            workspaceDataService: {
              findWorktreeContext: (id: string) =>
                Promise.resolve(id === WORKSPACE_ID ? { id, worktreePath: worktree } : null),
            },
          },
        })
      )
    );
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const download = (path: string, headers?: Record<string, string>) =>
    sendTestRequest(app, { path: workspaceFileDownloadUrl(WORKSPACE_ID, path), headers });

  it('streams the full file as a sandboxed, uncached attachment', async () => {
    const response = await download('build/app.bin', { 'Sec-Fetch-Site': 'same-origin' });

    expect(response.status).toBe(200);
    expect(response.bytes.equals(BINARY)).toBe(true);
    expect(response.headers['content-type']).toBe('application/octet-stream');
    expect(response.headers['content-length']).toBe(String(BINARY.length));
    expect(response.headers['content-disposition']).toBe('attachment; filename=app.bin');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(response.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
  });

  it('serves an empty file and answers HEAD without a body', async () => {
    const empty = await download('empty.dat');
    expect(empty.status).toBe(200);
    expect(empty.bytes.length).toBe(0);

    const head = await sendTestRequest(app, {
      method: 'HEAD',
      path: workspaceFileDownloadUrl(WORKSPACE_ID, 'build/app.bin'),
    });
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe(String(BINARY.length));
    expect(head.text).toBe('');
  });

  it('refuses paths outside the worktree, including through a symlink', async () => {
    for (const path of ['../secret.txt', 'build/../../secret.txt', 'escape.txt']) {
      const response = await download(path);
      expect(response.status, path).toBe(400);
      expect(response.text).not.toContain('outside the worktree');
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('answers 404 for a missing file or workspace and 400 for a directory or bad query', async () => {
    expect((await download('build/missing.bin')).status).toBe(404);
    expect(
      (
        await sendTestRequest(app, {
          path: workspaceFileDownloadUrl('other-workspace', 'build/app.bin'),
        })
      ).status
    ).toBe(404);
    expect((await download('build')).status).toBe(400);
    expect(
      (await sendTestRequest(app, { path: `${WORKSPACE_FILE_DOWNLOAD_ROUTE}?path=a` })).status
    ).toBe(400);
  });

  it('refuses cross-site requests and foreign origins', async () => {
    const crossSite = await download('build/app.bin', { 'Sec-Fetch-Site': 'cross-site' });
    expect(crossSite.status).toBe(403);
    expect(crossSite.bytes.equals(BINARY)).toBe(false);

    const foreign = await download('build/app.bin', { Origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
  });

  it('keeps other methods and paths uncached 404s', async () => {
    const post = await sendTestRequest(app, {
      method: 'POST',
      path: workspaceFileDownloadUrl(WORKSPACE_ID, 'build/app.bin'),
    });
    expect(post.status).toBe(404);
    const nested = await sendTestRequest(app, { path: `${WORKSPACE_FILE_DOWNLOAD_ROUTE}/x` });
    expect(nested.status).toBe(404);
    expect(nested.headers['cache-control']).toBe('no-store');
  });
});
