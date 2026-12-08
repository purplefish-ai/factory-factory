import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/backend/services/session/service/lifecycle/session-lifecycle.test-helpers';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { ClaudeModelCatalogService } from './claude-model-catalog.service';

function catalog() {
  return [{ id: 'claude-test', displayName: 'Claude Test', description: 'Test model' }];
}

const probe = vi.fn();

describe('ClaudeModelCatalogService', () => {
  afterEach(() => {
    vi.useRealTimers();
    probe.mockReset();
  });

  it('shares discovery across concurrent consumers', async () => {
    const pending = createDeferred<ReturnType<typeof catalog>>();
    const fetchModels = vi.fn(() => pending.promise);
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });

    const first = service.getModels();
    const second = service.getModels(NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID);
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
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });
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
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });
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

  it('aborts and drains every profile before stopping', async () => {
    const started = createDeferred<void>();
    const drain = createDeferred<void>();
    const signals: AbortSignal[] = [];
    const service = new ClaudeModelCatalogService({
      fetchProfileModels: probe,
      fetchModels: (signal, retain) => {
        if (!signal) {
          throw new Error('Expected cancellation signal');
        }
        retain?.(drain.promise);
        signals.push(signal);
        if (signals.length === 2) {
          started.resolve();
        }
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });
    const pending = Promise.allSettled([service.getModels('work'), service.getModels('personal')]);
    await started.promise;
    const stopped = vi.fn();
    const stopping = service.stop().then(stopped);
    await pending;
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
    await expect(service.getModels()).rejects.toThrow('Model catalog discovery stopped');
    drain.resolve();
    await stopping;
    expect(stopped).toHaveBeenCalledOnce();
  });

  it('returns the models from the verified profile probe', async () => {
    const env = { CLAUDE_CONFIG_DIR: '/profiles/work' };
    const fetchModels = vi.fn();
    probe.mockResolvedValueOnce(catalog());
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });
    await expect(service.probeModels(env)).resolves.toEqual(catalog());
    expect(probe).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
      expect.any(Function),
      env
    );
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it('aborts the Auto probe and waits for its retained process lifetime', async () => {
    const drain = createDeferred<void>();
    const env = { CLAUDE_CONFIG_DIR: '/profiles/work' };
    probe.mockImplementationOnce((signal: AbortSignal, retain: (closed: Promise<void>) => void) => {
      retain(drain.promise);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const fetchModels = vi.fn(async () => catalog());
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });
    const result = expect(service.probeModels(env)).rejects.toThrow(
      'Model catalog discovery stopped'
    );
    expect(probe).toHaveBeenCalledWith(expect.any(AbortSignal), expect.any(Function), env);
    expect(fetchModels).not.toHaveBeenCalled();
    const stopped = vi.fn();
    const stopping = service.stop().then(stopped);
    expect(stopped).not.toHaveBeenCalled();
    drain.resolve();
    await result;
    await stopping;
    await expect(service.probeModels(env)).rejects.toThrow('Model catalog discovery stopped');
  });

  it('shares discovery failures and retries on the next request', async () => {
    const pending = createDeferred<ReturnType<typeof catalog>>();
    const fetchModels = vi.fn(() => pending.promise);
    const service = new ClaudeModelCatalogService({ fetchModels, fetchProfileModels: probe });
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
