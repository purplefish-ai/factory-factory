import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { TRPCError } from '@trpc/server';
import { type Request, type Response, Router } from 'express';
import type { AppContext } from '@/backend/app-context';
import { toError } from '@/backend/lib/error-utils';
import { openRegularFile } from '@/backend/lib/file-preview';
import { isBrowserRequestAllowed } from '@/backend/lib/request-trust';
import {
  resolveWorkspaceFile,
  toTemporaryFileError,
} from '@/backend/trpc/workspace/workspace-file-access';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function refuse(res: Response, status: 400 | 403 | 404 | 500, message: string): void {
  res.status(status).set('Cache-Control', 'no-store').type('text/plain').send(message);
}

/** Map the viewer's resolution and open failures onto HTTP statuses. */
function statusFor(error: unknown): { status: 400 | 404 | 500; message: string } {
  if (error instanceof TRPCError) {
    if (error.code === 'NOT_FOUND') {
      return { status: 404, message: error.message };
    }
    if (error.code === 'BAD_REQUEST') {
      return { status: 400, message: error.message };
    }
  }
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return { status: 404, message: 'File not found' };
  }
  if (error instanceof Error && 'code' in error && error.code === 'ELOOP') {
    return { status: 400, message: 'Invalid file path' };
  }
  const message = toError(error).message;
  if (
    message === 'Invalid file path' ||
    message === 'Path is a directory' ||
    message === 'Path is not a regular file'
  ) {
    return { status: 400, message };
  }
  return { status: 500, message: "Couldn't read the file" };
}

/**
 * Streams a file the viewer can open, as a download at its full size.
 *
 * Threat model: the same as `workspace.readFile`, which already returns these
 * bytes to any caller past the browser boundary, so this adds no reach, only
 * size. Cross-site requests are refused by `Origin`, `Host` and
 * `Sec-Fetch-Site` as for chat images. The response is an `attachment` of
 * `application/octet-stream`, served `nosniff`, `same-origin` and sandboxed,
 * so another site cannot embed or run it.
 */
export function createWorkspaceFileDownloadRouter(appContext: AppContext): Router {
  const router = Router();
  const logger = appContext.services.createLogger('workspace-file-download');

  router.get('/', async (req, res) => {
    const { configService, workspaceDataService } = appContext.services;
    const corsConfig = configService.getCorsConfig();
    const allowed =
      isBrowserRequestAllowed(
        { origin: header(req, 'origin'), host: req.headers.host, localPort: req.socket.localPort },
        corsConfig,
        () => configService.getBackendHost()
      ) &&
      (corsConfig.disableCorsChecks === true || header(req, 'sec-fetch-site') !== 'cross-site');
    if (!allowed) {
      refuse(res, 403, 'Forbidden');
      return;
    }

    const { workspaceId, path: filePath } = req.query;
    if (typeof workspaceId !== 'string' || typeof filePath !== 'string' || !filePath) {
      refuse(res, 400, 'workspaceId and path are required');
      return;
    }

    let isTemporary = filePath.startsWith('/');
    let opened: Awaited<ReturnType<typeof openRegularFile>>;
    try {
      const file = await resolveWorkspaceFile(workspaceDataService, workspaceId, filePath);
      isTemporary = file.isTemporary;
      opened = await openRegularFile(file.fullPath, {
        withinDirectory: file.boundary?.root,
        validateFile: file.boundary?.validate,
      });
    } catch (error) {
      const { status, message } = statusFor(isTemporary ? toTemporaryFileError(error) : error);
      refuse(res, status, message);
      return;
    }

    const { handle, stats } = opened;
    res.attachment(path.basename(filePath));
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(stats.size),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    if (req.method === 'HEAD' || stats.size === 0) {
      await handle.close();
      res.end();
      return;
    }
    // Send the size the headers promised, even if the file grows meanwhile.
    const stream = handle.createReadStream({ start: 0, end: stats.size - 1 });
    try {
      await pipeline(stream, res, { end: false });
    } catch (error) {
      // The client may cancel a download; the headers are already sent either way.
      logger.debug('Workspace file download ended early', {
        workspaceId,
        error: toError(error).message,
      });
      res.destroy();
      return;
    }
    if (stream.bytesRead < stats.size) {
      // The file shrank while it was read. Drop the connection so the browser
      // reports a failed download instead of waiting for the promised bytes.
      logger.debug('Workspace file shrank during download', { workspaceId });
      res.destroy();
      return;
    }
    res.end();
  });

  // Nothing else lives under the route; keep other methods and paths uncached.
  router.all('/{*rest}', (_req, res) => refuse(res, 404, 'Not found'));

  return router;
}
