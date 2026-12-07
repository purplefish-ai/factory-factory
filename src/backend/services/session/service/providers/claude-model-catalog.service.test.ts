import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/backend/services/session/service/lifecycle/session-lifecycle.test-helpers';
import { ClaudeModelCatalogService } from './claude-model-catalog.service';

function catalog() {
  return [{ id: 'claude-test', displayName: 'Claude Test', description: 'Test model' }];
}

describe('ClaudeModelCatalogService', () => {
  afterEach(() => vi.useRealTimers());

  it('shares discovery across concurrent consumers', async () => {
    const pending = createDeferred<ReturnType<typeof catalog>>();
    const fetchModels = vi.fn(() => pending.promise);
    const service = new ClaudeModelCatalogService({ fetchModels });

    const first = service.getModels();
    const second = service.getModels();
    pending.resolve(catalog());

    await expect(first).resolves.toEqual(catalog());
    await expect(second).resolves.toEqual(catalog());
    expect(fetchModels).toHaveBeenCalledOnce();
  });

  it('caches and coalesces model discovery within each Claude profile', async () => {
    const fetchModels = vi.fn(
      async (
        _signal?: AbortSignal,
        _retain?: (drained: Promise<void>) => void,
        accountId?: string
      ) => [{ ...catalog()[0]!, id: accountId ?? 'native' }]
    );
    const service = new ClaudeModelCatalogService({ fetchModels });
    await expect(
      Promise.all([
        service.getModels('work'),
        service.getModels('personal'),
        service.getModels('work'),
        service.getModels(),
      ])
    ).resolves.toMatchObject([
      [{ id: 'work' }],
      [{ id: 'personal' }],
      [{ id: 'work' }],
      [{ id: 'native' }],
    ]);
    expect(fetchModels).toHaveBeenCalledTimes(3);
  });

  it('serves successful discovery while refreshing after five minutes', async () => {
    vi.useFakeTimers();
    const pending = createDeferred<ReturnType<typeof catalog>>();
    const fetchModels = vi.fn(() => pending.promise);
    const service = new ClaudeModelCatalogService({ fetchModels });
    const first = service.getModels();
    await vi.advanceTimersByTimeAsync(5000);
    pending.resolve(catalog());
    await first;

    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    await expect(service.getModels()).resolves.toEqual(catalog());
    expect(fetchModels).toHaveBeenCalledOnce();
    fetchModels.mockResolvedValue([{ ...catalog()[0]!, id: 'new-model' }]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(service.getModels()).resolves.toEqual(catalog());
    await vi.advanceTimersByTimeAsync(0);
    await expect(service.getModels()).resolves.toMatchObject([{ id: 'new-model' }]);
    expect(fetchModels).toHaveBeenCalledTimes(2);
  });

  it('shares discovery failures and retries on the next request', async () => {
    const pending = createDeferred<ReturnType<typeof catalog>>();
    const fetchModels = vi.fn(() => pending.promise);
    const service = new ClaudeModelCatalogService({ fetchModels });
    const first = service.getModels();
    const second = service.getModels();
    const error = new Error('Claude ACP unavailable');
    const results = Promise.allSettled([first, second]);
    pending.reject(error);
    await expect(results).resolves.toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    expect(fetchModels).toHaveBeenCalledOnce();

    fetchModels.mockResolvedValue(catalog());
    await expect(service.getModels()).resolves.toEqual(catalog());
    expect(fetchModels).toHaveBeenCalledTimes(2);
  });
});
