import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { waitForPackedDatabase, withPackedServer } from './packed-server-process.mjs';

const ORIGIN = 'http://127.0.0.1:4311';

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  constructor(readonly pid: number | undefined) {
    super();
  }
  exitCode: number | null = null;
  signalCode: string | null = null;

  reportPort() {
    this.stdout.write('Port 4310 is already in use\nBACKEND_PO');
    this.stdout.write('RT:4311\r\n');
  }

  exit(code: number) {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

function untilAbort(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
    }
  });
}

function fixture(child = new FakeChild(321)) {
  const probeReady = vi.fn<(origin: string, signal: AbortSignal) => Promise<void>>(
    async () => undefined
  );
  const verify = vi.fn<(origin: string, signal: AbortSignal) => Promise<string>>(
    async (origin) => origin
  );
  const stop = vi.fn((_child: FakeChild) => {
    child.exit(0);
    child.stdout.end();
    return Promise.resolve();
  });
  return { child, options: { startupTimeoutMs: 15_000, probeReady, verify, stop } };
}

describe('withPackedServer', () => {
  it('uses the port reported across stdout chunks after a collision', async () => {
    const { child, options } = fixture();
    const checked = withPackedServer(child, options);
    child.reportPort();

    await expect(checked).resolves.toBe(ORIGIN);
    expect(options.probeReady).toHaveBeenCalledWith(ORIGIN, expect.any(AbortSignal));
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
    expect(child.listenerCount('error')).toBe(0);
    expect(child.listenerCount('exit')).toBe(0);
  });

  it('fails promptly if the child exits before reporting a port', async () => {
    const { child, options } = fixture();
    const checked = withPackedServer(child, options);
    child.exit(3);

    await expect(checked).rejects.toThrow(/exited.*3/i);
    expect(options.probeReady).not.toHaveBeenCalled();
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
  });

  it('preserves a spawn error and still tears down', async () => {
    const { child, options } = fixture();
    const checked = withPackedServer(child, options);
    const failure = new Error('synthetic spawn failure');
    child.emit('error', failure);

    await expect(checked).rejects.toBe(failure);
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
  });

  it('handles a late spawn error from a child without a pid during cancellation', async () => {
    const { child, options } = fixture(new FakeChild(undefined));
    const observed = Promise.withResolvers<boolean>();
    options.stop.mockImplementation((failedChild) => {
      setImmediate(() => {
        const listening = failedChild.listenerCount('error') > 0;
        if (listening) {
          failedChild.emit('error', new Error('late spawn error'));
        }
        observed.resolve(listening);
      });
      return Promise.resolve();
    });

    const reason = new Error('caller cancelled before spawn');
    await expect(
      withPackedServer(child, { ...options, signal: AbortSignal.abort(reason) })
    ).rejects.toBe(reason);
    await expect(observed.promise).resolves.toBe(true);
    expect(child.listenerCount('error')).toBe(0);
  });

  it('does not probe a child when the caller signal is already aborted', async () => {
    const { child, options } = fixture();
    const reason = new Error('caller cancelled before startup');
    await expect(
      withPackedServer(child, { ...options, signal: AbortSignal.abort(reason) })
    ).rejects.toBe(reason);
    expect(options.probeReady).not.toHaveBeenCalled();
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
  });

  it('bounds the port wait and the readiness probe with one startup deadline', async () => {
    vi.useFakeTimers();
    try {
      const { child, options } = fixture();
      const probing = Promise.withResolvers<AbortSignal>();
      options.probeReady.mockImplementation(async (_origin, signal) => {
        probing.resolve(signal);
        await untilAbort(signal);
      });
      const checked = withPackedServer(child, { ...options, startupTimeoutMs: 100 });
      const rejected = expect(checked).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(70);
      child.reportPort();
      const probeSignal = await Promise.race([probing.promise, checked]);
      expect(probeSignal).toMatchObject({ aborted: false });
      await vi.advanceTimersByTimeAsync(30);

      await rejected;
      expect(probeSignal).toMatchObject({ aborted: true });
      expect(options.verify).not.toHaveBeenCalled();
      expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the process signal listener installed until interrupted teardown finishes', async () => {
    const { child, options } = fixture();
    const probing = Promise.withResolvers<AbortSignal>();
    const stopping = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    options.probeReady.mockImplementation(async (_origin, signal) => {
      probing.resolve(signal);
      await untilAbort(signal);
    });
    options.stop.mockImplementation(async () => {
      stopping.resolve();
      await stopped.promise;
    });
    const previous = process.listeners('SIGINT');
    const checked = withPackedServer(child, options);
    child.reportPort();
    const signal = await Promise.race([probing.promise, checked]);
    const interrupt = process.listeners('SIGINT').find((listener) => !previous.includes(listener));
    expect(interrupt).toBeTypeOf('function');
    interrupt?.('SIGINT');
    const rejected = expect(checked).rejects.toThrow(/interrupted.*SIGINT/i);
    await Promise.race([stopping.promise, checked]);

    try {
      expect(signal).toMatchObject({ aborted: true });
      expect(process.listeners('SIGINT')).toContain(interrupt);
    } finally {
      stopped.resolve();
      child.stdout.end();
    }
    await rejected;
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
    expect(process.listeners('SIGINT')).toEqual(previous);
  });

  it('joins cancelled verification before tearing down after the child exits', async () => {
    const { child, options } = fixture();
    const verifying = Promise.withResolvers<void>();
    const joining = Promise.withResolvers<void>();
    const verified = Promise.withResolvers<void>();
    options.verify.mockImplementation(async (_origin, signal) => {
      verifying.resolve();
      try {
        return await untilAbort(signal);
      } finally {
        joining.resolve();
        await verified.promise;
      }
    });
    const checked = withPackedServer(child, options);
    child.reportPort();
    await Promise.race([verifying.promise, checked]);
    child.exit(5);
    const rejected = expect(checked).rejects.toThrow(/exited.*5/i);
    try {
      await Promise.race([joining.promise, checked]);
      expect(options.stop).not.toHaveBeenCalled();
    } finally {
      verified.resolve();
    }
    await rejected;
    expect(options.stop).toHaveBeenCalledExactlyOnceWith(child);
  });

  it('leaves verification to its own budget after readiness', async () => {
    vi.useFakeTimers();
    try {
      const { child, options } = fixture();
      const verifying = Promise.withResolvers<AbortSignal>();
      const verified = Promise.withResolvers<string>();
      options.verify.mockImplementation((_origin, signal) => {
        verifying.resolve(signal);
        return verified.promise;
      });
      const checked = withPackedServer(child, { ...options, startupTimeoutMs: 100 });
      child.reportPort();
      const signal = await Promise.race([verifying.promise, checked]);
      await vi.advanceTimersByTimeAsync(100);
      expect(signal).toMatchObject({ aborted: false });
      verified.resolve(ORIGIN);

      await expect(checked).resolves.toBe(ORIGIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a teardown failure alongside the startup failure', async () => {
    const { child, options } = fixture();
    const startupFailure = new Error('bad readiness response');
    const stopFailure = new Error('tree did not stop');
    options.probeReady.mockRejectedValue(startupFailure);
    options.stop.mockRejectedValue(stopFailure);
    const checked = withPackedServer(child, options);
    child.reportPort();

    await expect(checked).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [startupFailure, stopFailure],
    });
    child.stdout.end();
  });
});

describe('waitForPackedDatabase', () => {
  it('retries a non-ready response whose body has already failed', async () => {
    const body = new ReadableStream({
      cancel() {
        throw new Error('response body reset');
      },
    });
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(body, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ database: 'connected' }));
    try {
      await expect(
        waitForPackedDatabase(ORIGIN, new AbortController().signal, z)
      ).resolves.toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      fetch.mockRestore();
    }
  });

  it('stops polling if the caller aborts while discarding a non-ready response', async () => {
    const cancellation = new AbortController();
    const reason = new Error('probing interrupted');
    const body = new ReadableStream({
      cancel() {
        cancellation.abort(reason);
        throw new Error('response body reset');
      },
    });
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(body, { status: 503 }));
    try {
      await expect(waitForPackedDatabase(ORIGIN, cancellation.signal, z)).rejects.toBe(reason);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });
});
