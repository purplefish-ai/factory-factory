import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { createWorkspacePrMcpGrants } from '@/backend/lib/workspace-pr-mcp-grant';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createContext } from './trpc';
import { workspacePrToolsRouter } from './workspace-pr-tools.trpc';

const url = 'https://github.com/owner/repo/pull/17';

function fixture() {
  const registry = createWorkspacePrMcpGrants();
  const attach = vi.fn().mockResolvedValue({
    outcome: 'attached',
    prId: 'pr',
    syncStatus: 'pending',
  });
  const list = vi.fn().mockResolvedValue([
    { id: 'a', url, number: 17, title: 'PR', state: 'OPEN', syncedAt: null },
    { id: 'b', url, number: 18, title: null, state: 'OPEN', syncedAt: new Date() },
  ]);
  const findWorkspace = vi.fn().mockResolvedValue({ worktreePath: '/worktree', status: 'READY' });
  const active = vi.fn(() => true);
  const grant = registry.prepare({
    sessionId: 's',
    workspaceId: 'w',
    incarnationId: 'i',
    isActive: active,
  });
  const appContext = unsafeCoerce<AppContext>({
    services: {
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
        getBackendHost: () => 'localhost',
      },
      workspacePrMcpGrants: registry,
      workspaceDataService: { findWorktreeContext: findWorkspace },
      workspacePrSnapshotService: { listLinkedPage: list },
      prSnapshotService: { attachToolDiscoveredPRAndRefresh: attach },
    },
  });
  const caller = (auth?: string, ip = '127.0.0.1') =>
    workspacePrToolsRouter.createCaller(
      createContext(appContext)({
        req: unsafeCoerce<Request>({
          ip,
          socket: { localPort: 3001 },
          headers: { host: 'localhost:3001', authorization: auth },
        }),
      })
    );
  const authorization = `Bearer ${grant.token}`;
  return { active, attach, authorization, caller, grant, list, findWorkspace, registry };
}

describe('Workspace PR tools transport', () => {
  it('links in the grant workspace and returns a retained association with pending sync', async () => {
    const f = fixture();
    await expect(f.caller(f.authorization).link({ url })).resolves.toEqual({
      url,
      outcome: 'attached',
      prId: 'pr',
      syncStatus: 'pending',
    });
    expect(f.attach).toHaveBeenCalledExactlyOnceWith('w', '/worktree', url, expect.any(Function));
  });

  it('lists a bounded page of stored metadata for the current workspace', async () => {
    const f = fixture();
    await expect(f.caller(f.authorization).list({ limit: 1 })).resolves.toEqual({
      items: [{ prId: 'a', url, number: 17, title: 'PR', state: 'OPEN', syncStatus: 'pending' }],
      nextCursor: 'a',
    });
    expect(f.list).toHaveBeenCalledExactlyOnceWith('w', { limit: 1 });
    expect(f.attach).not.toHaveBeenCalled();
  });

  it('derives a separate child-workspace identity and rejects explicit retargeting', async () => {
    const f = fixture();
    const grant = f.registry.prepare({
      sessionId: 'child-session',
      workspaceId: 'child',
      incarnationId: 'child-runtime',
      isActive: () => true,
    });
    const caller = f.caller(`Bearer ${grant.token}`);
    await expect(caller.link({ url, workspaceId: 'w' } as { url: string })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(f.attach).not.toHaveBeenCalled();
    await caller.link({ url });
    expect(f.attach).toHaveBeenCalledExactlyOnceWith(
      'child',
      '/worktree',
      url,
      expect.any(Function)
    );
  });

  it('rejects remote, absent, and revoked runtime credentials', async () => {
    const f = fixture();
    await expect(f.caller().link({ url })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(f.caller(f.authorization, '192.0.2.1').link({ url })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    f.grant.revoke();
    await expect(f.caller(f.authorization).list({})).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(f.attach).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled();
  });

  it('withholds a link result when the runtime stops before the response', async () => {
    const f = fixture();
    f.attach.mockImplementationOnce(async () => {
      f.active.mockReturnValue(false);
      return { outcome: 'attached', prId: 'pr', syncStatus: 'pending' };
    });
    await expect(f.caller(f.authorization).link({ url })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(f.attach).toHaveBeenCalledOnce();
  });

  it('rejects a runtime stopped during an asynchronous workspace lookup', async () => {
    const f = fixture();
    f.findWorkspace.mockImplementationOnce(async () => {
      f.active.mockReturnValue(false);
      return { worktreePath: '/worktree', status: 'READY' };
    });
    await expect(f.caller(f.authorization).link({ url })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(f.attach).not.toHaveBeenCalled();
  });
});
