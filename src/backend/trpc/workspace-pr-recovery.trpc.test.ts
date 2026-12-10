import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { createWorkspacePrRecovery } from '@/backend/orchestration/pull-requests/workspace-pr-recovery';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createContext } from './trpc';
import { workspacePrRecoveryRouter } from './workspace-pr-recovery.trpc';

const scope = {
  workspaceIds: ['workspace'],
  from: '2026-12-01T00:00:00Z',
  to: '2026-12-02T00:00:00Z',
  candidateLimit: 10,
};

function fixture(ip = '127.0.0.1') {
  const findPRRecoveryContext = vi.fn().mockResolvedValue(null);
  const attachToolDiscoveredPRAndRefresh = vi.fn();
  const services = {
    configService: {
      getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
      getBackendHost: () => 'localhost',
    },
    workspaceDataService: { findPRRecoveryContext },
    prSnapshotService: { attachToolDiscoveredPRAndRefresh },
  };
  const appContext = unsafeCoerce<AppContext>({
    services: {
      ...services,
      workspacePrRecovery: createWorkspacePrRecovery(() => unsafeCoerce(services)),
    },
  });
  const caller = workspacePrRecoveryRouter.createCaller(
    createContext(appContext)({
      req: unsafeCoerce<Request>({
        ip,
        socket: { localPort: 3001 },
        headers: { host: 'localhost:3001' },
      }),
    })
  );
  return { caller, findPRRecoveryContext, attachToolDiscoveredPRAndRefresh };
}

describe('Workspace PR recovery transport', () => {
  it('previews scoped unavailable history without running an attachment', async () => {
    const f = fixture();
    await expect(f.caller.preview(scope)).resolves.toEqual({
      truncated: false,
      workspaces: [{ id: 'workspace', historyComplete: false, eligible: false }],
      candidates: [],
    });
    expect(f.findPRRecoveryContext).toHaveBeenCalledExactlyOnceWith('workspace');
    expect(f.attachToolDiscoveredPRAndRefresh).not.toHaveBeenCalled();
  });

  it('rejects remote preview and apply before looking up workspace context', async () => {
    const f = fixture('192.0.2.1');
    await expect(f.caller.preview(scope)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      f.caller.applySelected({
        ...scope,
        selected: [
          { evidenceId: 'a'.repeat(64), workspaceId: 'workspace', repo: 'org/repo', number: 2 },
        ],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.findPRRecoveryContext).not.toHaveBeenCalled();
  });

  it('rejects selection outside the supplied scope', async () => {
    const f = fixture();
    await expect(
      f.caller.applySelected({
        ...scope,
        selected: [
          { evidenceId: 'a'.repeat(64), workspaceId: 'other', repo: 'org/repo', number: 2 },
        ],
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.findPRRecoveryContext).not.toHaveBeenCalled();
  });

  it('rejects a repeated evidence ID before reading workspace context', async () => {
    const f = fixture();
    const selected = {
      evidenceId: 'a'.repeat(64),
      workspaceId: 'workspace',
      repo: 'org/repo',
      number: 2,
    };
    await expect(
      f.caller.applySelected({
        ...scope,
        selected: [selected, { ...selected, repo: 'Org/Repo' }],
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.findPRRecoveryContext).not.toHaveBeenCalled();
  });
});
