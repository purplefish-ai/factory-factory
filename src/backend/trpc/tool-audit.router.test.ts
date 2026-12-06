import { describe, expect, it, vi } from 'vitest';
import { ToolAuditError } from '@/backend/services/tool-audit';
import { toolAuditRouter } from './tool-audit.trpc';
import type { Context, RequestTrustInfo } from './trpc';

const valid = {
  enabled: true,
  bucket: 'audit-bucket',
  region: 'us-east-1',
  prefix: '',
  profile: '',
  endpointUrl: '',
  kmsKeyId: '',
  awsCliPath: '',
  uploadIntervalSec: 30,
};

function setup(requestTrust?: RequestTrustInfo, locked = false) {
  const service = {
    getSettings: vi.fn(async () => ({ ...valid, installationId: 'i' })),
    isLocked: vi.fn(() => locked),
    getStatus: vi.fn(() => ({ enabled: false, code: 'off' })),
    updateSettings: vi.fn(async (input: unknown) => input),
    testConnection: vi.fn(async () => ({ ok: true })),
  };
  const caller = toolAuditRouter.createCaller({
    requestTrust,
    appContext: {
      services: {
        toolAuditService: service,
        configService: {
          getCorsConfig: () => ({
            allowedOrigins: ['http://localhost:3000'],
            trustedLocalCidrs: [],
            disableCorsChecks: false,
          }),
          getBackendHost: () => undefined,
        },
      },
    },
  } as unknown as Context);
  return { caller, service };
}

const appRequest: RequestTrustInfo = {
  isLocal: true,
  remoteAddress: '127.0.0.1',
  origin: 'http://localhost:3000',
};

describe('toolAuditRouter', () => {
  it('reads settings with the lock, and status', async () => {
    const { caller } = setup(appRequest, true);
    expect(await caller.getConfig()).toMatchObject({
      locked: true,
      settings: { bucket: 'audit-bucket' },
    });
    expect(await caller.getStatus()).toMatchObject({ code: 'off' });
  });

  it('saves and tests from the app', async () => {
    const { caller, service } = setup(appRequest);
    await caller.updateConfig(valid);
    expect(service.updateSettings).toHaveBeenCalledWith(valid);
    expect(await caller.testConnection()).toEqual({ ok: true });
  });

  it('works for in-process callers, which cross no HTTP boundary', async () => {
    const { caller, service } = setup(undefined);
    await caller.updateConfig(valid);
    expect(service.updateSettings).toHaveBeenCalledOnce();
  });

  it('refuses a change from a local client that sends no Origin, such as curl in an agent shell', async () => {
    const { caller, service } = setup({ isLocal: true, remoteAddress: '127.0.0.1' });
    await expect(caller.updateConfig({ ...valid, enabled: false })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(caller.testConnection()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(service.updateSettings).not.toHaveBeenCalled();
    // Reading is still allowed without an Origin.
    await expect(caller.getStatus()).resolves.toBeDefined();
  });

  it.each([
    { isLocal: false, remoteAddress: '203.0.113.2' },
    { isLocal: true, remoteAddress: '127.0.0.1', origin: 'https://untrusted.example' },
  ])('refuses every call from an untrusted caller: %j', async (trust) => {
    const { caller, service } = setup(trust);
    await expect(caller.getConfig()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.getStatus()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.updateConfig(valid)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(service.updateSettings).not.toHaveBeenCalled();
  });

  it('rejects invalid input before the service sees it', async () => {
    const { caller, service } = setup(appRequest);
    await expect(caller.updateConfig({ ...valid, bucket: 'NOT VALID' })).rejects.toBeDefined();
    await expect(caller.updateConfig({ ...valid, uploadIntervalSec: 5 })).rejects.toBeDefined();
    await expect(caller.updateConfig({ ...valid, awsCliPath: 'aws' })).rejects.toBeDefined();
    expect(service.updateSettings).not.toHaveBeenCalled();
  });

  it('maps a locked installation to forbidden and a refusal to bad request', async () => {
    const { caller, service } = setup(appRequest, true);
    service.updateSettings.mockRejectedValueOnce(new ToolAuditError('LOCKED', 'managed'));
    await expect(caller.updateConfig(valid)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'managed',
    });
    service.updateSettings.mockRejectedValueOnce(new ToolAuditError('INCOMPLETE', 'need bucket'));
    await expect(caller.updateConfig(valid)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
