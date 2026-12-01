// Drives the packed setup terminal over a WebSocket. `z` is the installed
// package's Zod, so the check uses the dependencies it ships.
//
// The shell is asked to exit only after its output has been seen. node-pty
// reports a PTY exit once its reader closes, or 200 ms after the process exits
// if the reader has not closed by then, and in that case it discards output
// it has not read yet. Output printed in the same line as `exit` can therefore
// be lost on a busy machine, and the check must not depend on it.
const MARKER = 'packed-ready';

/** @param {{ z: typeof import('zod').z, windows: boolean, timeoutMs?: number, signal?: AbortSignal }} options */
export async function verifySetupTerminal(socket, options) {
  const { z, windows, timeoutMs = 15_000, signal } = options;
  const terminalMessage = z.discriminatedUnion('type', [
    z.object({ type: z.literal('created') }),
    z.object({ type: z.literal('output'), data: z.string() }),
    z.object({ type: z.literal('error'), message: z.string() }),
    z.object({ type: z.literal('exit'), exitCode: z.number() }),
  ]);
  const input = (data) => socket.send(JSON.stringify({ type: 'input', data }));
  const result = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let disconnected = false;
  let output = '';
  let exitRequested = false;
  const open = () => socket.send(JSON.stringify({ type: 'create' }));
  const abort = () => result.reject(signal.reason);
  const close = () => {
    disconnected = true;
    closed.resolve();
    result.reject(new Error('Setup terminal disconnected'));
  };
  const receive = (data) => {
    try {
      const message = terminalMessage.parse(JSON.parse(data.toString()));
      if (message.type === 'created') {
        // The marker never appears in the echoed shell command.
        input(windows ? 'echo packed-^ready\r' : "printf 'packed-%s\\n' ready\r");
      } else if (message.type === 'output') {
        output = (output + message.data).slice(-8192);
        if (!exitRequested && output.includes(MARKER)) {
          exitRequested = true;
          input('exit 0\r');
        }
      } else if (message.type === 'exit' && message.exitCode === 0 && exitRequested) {
        result.resolve();
      } else {
        result.reject(new Error(`Setup terminal: ${JSON.stringify(message)}`));
      }
    } catch (error) {
      result.reject(error);
    }
  };
  socket.on('open', open);
  socket.on('error', result.reject);
  socket.on('close', close);
  socket.on('message', receive);
  const timer = setTimeout(() => result.reject(new Error('Setup terminal timed out')), timeoutMs);
  timer.unref();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) {
    abort();
  }
  try {
    await result.promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    socket.off('open', open);
    socket.off('message', receive);
    try {
      if (!disconnected) {
        socket.terminate();
      }
      await closed.promise;
    } finally {
      socket.off('error', result.reject);
      socket.off('close', close);
    }
  }
  signal?.throwIfAborted();
}
