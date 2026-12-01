import { Readable } from 'node:stream';

export function observeAcpStderr(
  stderr: Readable | null,
  log: (value: string) => void,
  token?: string
) {
  if (!stderr) {
    return;
  }
  if (!token) {
    stderr.on('data', (chunk: Buffer) => log(chunk.toString()));
    return;
  }

  const decoder = new TextDecoder();
  const reader = Readable.toWeb(stderr) as ReadableStream<Uint8Array>;
  void redactWorkspaceMcpOutput(reader, token)
    .pipeTo(new WritableStream({ write: (chunk) => log(decoder.decode(chunk)) }))
    .catch(() => undefined);
}

/** Filter line-delimited provider output before protocol handling or diagnostics. */
export function redactWorkspaceMcpOutput(input: ReadableStream<Uint8Array>, token: string) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = '';
  return input.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        const lineEnd = pending.lastIndexOf('\n') + 1;
        if (lineEnd > 0) {
          controller.enqueue(
            encoder.encode(pending.slice(0, lineEnd).replaceAll(token, '[redacted]'))
          );
          pending = pending.slice(lineEnd);
        }
      },
      flush(controller) {
        const remaining = pending + decoder.decode();
        if (remaining) {
          controller.enqueue(encoder.encode(remaining.replaceAll(token, '[redacted]')));
        }
      },
    })
  );
}
