import { describe, expect, it, vi } from 'vitest';
import { createTestProcessHandle } from '@/backend/services/session/service/acp/acp-runtime-manager.test-helpers';
import {
  markSessionLaunchSettingsApplied,
  readSessionLaunchSettings,
} from '@/backend/services/session/service/data/session-launch-settings';
import { captureSessionStartupIntent } from '@/backend/services/session/service/data/session-startup-intent';
import { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import {
  createLifecycleTestSession,
  createDeferred,
} from '@/backend/services/session/service/lifecycle/session-lifecycle.test-helpers';
import type { SessionConfigOption } from '@/shared/acp-protocol/sdk-types';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { SessionConfigService } from './session.config.service';
function options(effort: string): SessionConfigOption[] {
  return [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: 'model',
      options: [{ value: 'model', name: 'Model' }],
    },
    {
      id: 'effort',
      category: 'thought_level',
      name: 'Effort',
      type: 'select',
      currentValue: effort,
      options: ['low', 'medium'].map((value) => ({ value, name: value })),
    },
  ];
}
function fixture() {
  let row = createLifecycleTestSession({
    provider: 'CODEX',
    providerSessionId: 'thread',
    providerMetadata: unsafeCoerce({
      launchSettings: { reasoningEffort: 'medium', planModeEnabled: true, applied: false },
      acpConfigSnapshot: {
        provider: 'CODEX',
        providerSessionId: 'thread',
        configOptions: [
          ...options('medium'),
          {
            id: 'collaboration_mode',
            category: 'collaboration_mode',
            name: 'Plan',
            type: 'select',
            currentValue: 'plan',
            options: [
              { value: 'plan', name: 'Plan' },
              { value: 'default', name: 'Default' },
            ],
          },
        ],
      },
    }),
  });
  let failures = 0;
  const failedWrite = vi.fn();
  const accessor = {
    findConfigSnapshotState: vi.fn(() => Promise.resolve(structuredClone(row))),
    findById: vi.fn(() => Promise.resolve(structuredClone(row))),
    updateIfProviderIdentity: vi.fn((_id: string, expected: typeof row, update: object) => {
      if (failures > 0) {
        failures--;
        failedWrite();
        return Promise.reject(new Error('Storage unavailable'));
      }
      if (
        expected.providerSessionId !== row.providerSessionId ||
        JSON.stringify(expected.providerMetadata) !== JSON.stringify(row.providerMetadata) ||
        +expected.updatedAt !== +row.updatedAt
      ) {
        return Promise.resolve(0);
      }
      row = { ...row, ...update, updatedAt: new Date(+row.updatedAt + 1) };
      return Promise.resolve(1);
    }),
  };
  const repository = new SessionRepository(unsafeCoerce(accessor), unsafeCoerce({}));
  const handle = createTestProcessHandle({ provider: 'CODEX', providerSessionId: 'thread' });
  const runtime = {
    getClient: vi.fn<() => typeof handle | undefined>(),
    getPendingClient: vi.fn(),
    isStopInProgress: () => false,
  };
  const service = new SessionConfigService({
    repository,
    runtimeManager: unsafeCoerce(runtime),
    codexModelCatalogService: { getModels: vi.fn() },
    sessionDomainService: unsafeCoerce({ emitDelta: vi.fn() }),
  });
  const final = () => {
    runtime.getClient.mockReturnValue(handle);
    handle.configOptions = options('medium');
    return service.completeStartupConfiguration('session-1', {
      handle,
      intent: captureSessionStartupIntent(row),
      existingMetadata: markSessionLaunchSettingsApplied(row.providerMetadata),
      assertCurrent: () => {
        if (runtime.getClient() !== handle) {
          throw new Error('Runtime replaced');
        }
      },
      beforeComplete: () => Promise.resolve(),
      complete: () => handle.completeConfiguration(),
    });
  };
  return {
    accessor,
    handle,
    install: () => runtime.getClient.mockReturnValue(handle),
    repository,
    service,
    final,
    failedWrite,
    get row() {
      return row;
    },
    changeLaunch: (patch: { reasoningEffort?: string; planModeEnabled?: boolean }) => {
      row = {
        ...row,
        providerMetadata: {
          ...(row.providerMetadata as object),
          launchSettings: { ...readSessionLaunchSettings(row.providerMetadata), ...patch },
        },
      };
    },
    failWrites: (count: number) => {
      failures = count;
    },
  };
}
describe('durable final launch snapshot with production repository CAS', () => {
  it.each([
    {
      id: 'effort',
      value: 'low',
      expected: { reasoningEffort: 'low', planModeEnabled: true, applied: false },
    },
    {
      id: 'collaboration_mode',
      value: 'default',
      expected: { reasoningEffort: 'medium', planModeEnabled: false, applied: false },
    },
  ])(
    'retains explicit pending $id edits after a transient first write failure',
    async ({ id, value, expected }) => {
      const f = fixture();
      f.failWrites(1);
      await f.service.mutations.setSessionConfigOption('session-1', id, value);
      expect(readSessionLaunchSettings(f.row.providerMetadata)).toEqual(expected);
      expect(f.accessor.updateIfProviderIdentity).toHaveBeenCalledTimes(2);
    }
  );
  it('retries only the edited effort field while retaining freshly changed Plan intent', async () => {
    const f = fixture();
    f.accessor.updateIfProviderIdentity.mockImplementationOnce(() => {
      f.changeLaunch({ planModeEnabled: false });
      return Promise.reject(new Error('Transient failure'));
    });
    await f.service.mutations.setSessionConfigOption('session-1', 'effort', 'low');
    expect(readSessionLaunchSettings(f.row.providerMetadata)).toEqual({
      reasoningEffort: 'low',
      planModeEnabled: false,
      applied: false,
    });
  });
  it('retries only the edited Plan field while retaining freshly changed effort intent', async () => {
    const f = fixture();
    f.accessor.updateIfProviderIdentity.mockImplementationOnce(() => {
      f.changeLaunch({ reasoningEffort: 'low' });
      return Promise.reject(new Error('Transient failure'));
    });
    await f.service.mutations.setSessionConfigOption('session-1', 'collaboration_mode', 'default');
    expect(readSessionLaunchSettings(f.row.providerMetadata)).toEqual({
      reasoningEffort: 'low',
      planModeEnabled: false,
      applied: false,
    });
  });
  it.each([
    { id: 'effort', value: 'low' },
    { id: 'collaboration_mode', value: 'default' },
  ])('rejects stopped $id edits when both durable writes fail', async ({ id, value }) => {
    const f = fixture();
    f.failWrites(2);
    await expect(
      f.service.mutations.setSessionConfigOption('session-1', id, value)
    ).rejects.toThrow('Storage unavailable');
    expect(readSessionLaunchSettings(f.row.providerMetadata)).toEqual({
      reasoningEffort: 'medium',
      planModeEnabled: true,
      applied: false,
    });
  });
  it('preserves consumed launch intent when the first final write fails and retry succeeds', async () => {
    const f = fixture();
    f.failWrites(1);
    await f.final();
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(true);
    expect(f.accessor.updateIfProviderIdentity).toHaveBeenCalledTimes(2);
  });
  it('rejects final startup commit when both persistence attempts fail', async () => {
    const f = fixture();
    f.failWrites(2);
    await expect(f.final()).rejects.toThrow('Storage unavailable');
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(false);
  });
  it('keeps native update failures best-effort and releases the following final commit', async () => {
    const f = fixture();
    f.failWrites(2);
    const retryFailed = createDeferred<void>();
    f.failedWrite
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(retryFailed.resolve);
    f.install();
    f.service.applyConfigOptionsUpdateDelta('session-1', f.handle, options('low'));
    await retryFailed.promise;
    expect(f.accessor.updateIfProviderIdentity).toHaveBeenCalledTimes(2);
    await f.final();
    expect(f.accessor.updateIfProviderIdentity).toHaveBeenCalledTimes(3);
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(true);
    expect(f.row.providerMetadata).toMatchObject({
      acpConfigSnapshot: {
        configOptions: expect.arrayContaining([
          expect.objectContaining({ id: 'effort', currentValue: 'medium' }),
        ]),
      },
    });
  });
  it('obsoletes an earlier blocked native observation while the current final snapshot commits', async () => {
    const f = fixture();
    const reading = createDeferred<typeof f.row>();
    const readingStarted = createDeferred<void>();
    f.accessor.findConfigSnapshotState.mockImplementationOnce(() => {
      readingStarted.resolve();
      return reading.promise;
    });
    const native = f.service.persistAcpConfigSnapshot('session-1', {
      provider: 'CODEX',
      providerSessionId: 'thread',
      configOptions: options('low'),
    });
    await readingStarted.promise;
    let finished = false;
    const final = f.final().then(() => {
      finished = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const finishedBeforeOlderWrite = finished;
    reading.resolve(structuredClone(f.row));
    await Promise.all([native, final]);
    expect(finishedBeforeOlderWrite).toBe(true);
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(true);
    expect(f.row.providerMetadata).toMatchObject({
      acpConfigSnapshot: {
        configOptions: expect.arrayContaining([
          expect.objectContaining({ id: 'effort', currentValue: 'medium' }),
        ]),
      },
    });
  });
  it('lets current final startup persistence commit while obsolete native repository I/O remains blocked', async () => {
    const f = fixture();
    const reading = createDeferred<typeof f.row>();
    const readingStarted = createDeferred<void>();
    f.accessor.findConfigSnapshotState.mockImplementationOnce(() => {
      readingStarted.resolve();
      return reading.promise;
    });
    f.install();
    f.service.applyConfigOptionsUpdateDelta('session-1', f.handle, options('low'));
    await readingStarted.promise;
    expect(f.accessor.findConfigSnapshotState).toHaveBeenCalledOnce();
    let finished = false;
    const final = f.final().then(() => {
      finished = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const finishedBeforeOlderWrite = finished;
    reading.resolve(structuredClone(f.row));
    await final;
    expect(finishedBeforeOlderWrite).toBe(true);
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(true);
    expect(f.row.providerMetadata).toMatchObject({
      acpConfigSnapshot: {
        configOptions: expect.arrayContaining([
          expect.objectContaining({ id: 'effort', currentValue: 'medium' }),
        ]),
      },
    });
  });
  it('makes applied launch intent monotonic even for a later writer carrying stale metadata', async () => {
    const f = fixture();
    const stale = {
      launchSettings: { reasoningEffort: 'medium', planModeEnabled: true, applied: false },
    };
    await f.final();
    await f.repository.updateSession('session-1', {
      providerMetadata: {
        ...stale,
        acpConfigSnapshot: {
          provider: 'CODEX',
          providerSessionId: 'thread',
          configOptions: [],
          capturedAt: new Date().toISOString(),
        },
      },
    });
    expect(readSessionLaunchSettings(f.row.providerMetadata)?.applied).toBe(true);
  });
});
