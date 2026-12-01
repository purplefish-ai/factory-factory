import { createInterface } from 'node:readline';
import { setTimeout as delay, setImmediate as nextTurn } from 'node:timers/promises';
import { parseBackendPort } from './sandbox/ports.mjs';

const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function waitForPort(lines, signal) {
  return new Promise((resolve, reject) => {
    const dispose = () => {
      lines.off('line', onLine);
      signal.removeEventListener('abort', onAbort);
    };
    const onLine = (line) => {
      const port = parseBackendPort(`${line}\n`);
      if (port !== null) {
        dispose();
        resolve(port);
      }
    };
    const onAbort = () => {
      dispose();
      reject(signal.reason);
    };
    lines.on('line', onLine);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
  });
}

/**
 * Runs one packed server through port discovery, readiness, verification and
 * teardown. The child must have piped stdout. Both callbacks must settle when
 * their signal aborts, since teardown waits for their active work to finish.
 * Only port discovery and readiness share the startup deadline.
 *
 * @template T
 * @template Child
 * @param {Child} child
 * @param {{
 *   startupTimeoutMs: number,
 *   signal?: AbortSignal,
 *   probeReady: (origin: string, signal: AbortSignal) => Promise<void>,
 *   verify: (origin: string, signal: AbortSignal) => Promise<T>,
 *   stop: (child: Child) => void | Promise<void>,
 * }} options
 * @returns {Promise<T>}
 */
export async function withPackedServer(
  child,
  { startupTimeoutMs, signal, probeReady, verify, stop }
) {
  const lifecycle = new AbortController();
  const active = signal ? AbortSignal.any([signal, lifecycle.signal]) : lifecycle.signal;
  const startup = new AbortController();
  const starting = AbortSignal.any([active, startup.signal]);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => console.log(line));
  let stopping = false;
  let childErrorSeen = false;
  const onError = (error) => {
    childErrorSeen = true;
    if (!stopping) {
      lifecycle.abort(error);
    }
  };
  const onExit = (code, exitSignal) => {
    if (!stopping) {
      lifecycle.abort(new Error(`Packed serve exited: ${code ?? exitSignal}`));
    }
  };
  const interrupt = (name) =>
    lifecycle.abort(new Error(`Packed server check interrupted by ${name}`));
  child.on('error', onError);
  child.once('exit', onExit);
  for (const name of INTERRUPTS) {
    process.on(name, interrupt);
  }
  if (child.exitCode !== null || child.signalCode !== null) {
    onExit(child.exitCode, child.signalCode);
  }

  let result;
  const failures = [];
  try {
    const timeout = setTimeout(
      () =>
        startup.abort(
          new Error(`Timed out waiting for the packed server after ${startupTimeoutMs} ms`)
        ),
      startupTimeoutMs
    );
    let origin;
    try {
      const port = await waitForPort(lines, starting);
      origin = `http://127.0.0.1:${port}`;
      starting.throwIfAborted();
      await probeReady(origin, starting);
      starting.throwIfAborted();
    } catch (error) {
      starting.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    result = await verify(origin, active);
  } catch (error) {
    failures.push(active.aborted ? active.reason : error);
  } finally {
    stopping = true;
    try {
      await stop(child);
    } catch (error) {
      if (failures.length === 0 && active.aborted) {
        failures.push(active.reason);
      }
      failures.push(error);
    } finally {
      // Failed spawn can report its error on the next turn even when the caller
      // had already cancelled and stop had no pid to handle.
      if (child.pid === undefined && !childErrorSeen) {
        await nextTurn();
      }
      lines.close();
      child.off('error', onError);
      child.off('exit', onExit);
      for (const name of INTERRUPTS) {
        process.off(name, interrupt);
      }
    }
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, 'Packed server check and teardown failed');
  }
  if (failures.length > 0) {
    throw failures[0];
  }
  active.throwIfAborted();
  return result;
}

/** Polls for the packed database and validates the first healthy response. */
export async function waitForPackedDatabase(origin, signal, z) {
  const connected = z.object({ database: z.literal('connected') });
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch(`${origin}/health/database`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    }).catch(() => undefined);
    signal.throwIfAborted();
    if (response?.status === 200) {
      connected.parse(await response.json());
      return;
    }
    await response?.body?.cancel().catch(() => undefined);
    signal.throwIfAborted();
    await delay(500, undefined, { signal });
  }
}
