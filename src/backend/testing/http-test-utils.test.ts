import { createServer } from 'node:http';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { sendTestRequest } from './http-test-utils';

async function isIpv6LoopbackAvailable(): Promise<boolean> {
  const probe = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '::1', resolve);
    });
    return true;
  } catch {
    return false;
  } finally {
    if (probe.listening) {
      await new Promise<void>((resolve) => probe.close(() => resolve()));
    }
  }
}

const ipv6Available = await isIpv6LoopbackAvailable();

/** Answers with what it received, so tests see the request on the wire. */
const echo = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
    );
  });
});

describe('sendTestRequest', () => {
  it('sends the method, path, query and headers exactly as given, Host included', async () => {
    const response = await sendTestRequest(echo, {
      method: 'DELETE',
      path: '/a//b?x=1',
      query: { input: '{"json":"a b"}' },
      headers: { Host: 'evil.example:3000', Origin: '', 'X-Skipped': undefined },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      method: 'DELETE',
      url: '/a//b?x=1&input=%7B%22json%22%3A%22a%20b%22%7D',
      headers: { host: 'evil.example:3000', origin: '' },
    });
    expect(response.body).not.toHaveProperty('headers.x-skipped');
    // fetch adds fetch metadata that the request-trust gates read; this must not.
    expect(response.body).not.toHaveProperty('headers.sec-fetch-mode');
  });

  it('encodes JSON, form and multipart bodies with their content types', async () => {
    const json = await sendTestRequest(echo, { method: 'POST', path: '/', json: { json: null } });
    expect(json.body).toMatchObject({
      headers: { 'content-type': 'application/json' },
      body: '{"json":null}',
    });

    const form = await sendTestRequest(echo, {
      method: 'POST',
      path: '/',
      form: { password: 'a&b' },
    });
    expect(form.body).toMatchObject({
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'password=a%26b',
    });

    const multipart = await sendTestRequest(echo, {
      method: 'POST',
      path: '/',
      multipart: { x: '1' },
    });
    expect(multipart.body).toMatchObject({
      headers: { 'content-type': expect.stringMatching(/^multipart\/form-data; boundary=/) },
      body: expect.stringContaining('name="x"\r\n\r\n1\r\n'),
    });
  });

  it('decodes a compressed body and leaves non-JSON bodies unparsed', async () => {
    const app = createServer((_request, response) => {
      response.setHeader('content-type', 'text/plain');
      response.setHeader('content-encoding', 'br');
      response.end(brotliCompressSync('compressed text'));
    });

    const response = await sendTestRequest(app, { path: '/' });

    expect(response.headers['content-encoding']).toBe('br');
    expect(response.text).toBe('compressed text');
    expect(response.body).toBeUndefined();
  });

  it('undoes several content codings, last applied first, whatever their case', async () => {
    const app = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.setHeader('content-encoding', 'GZIP, br');
      response.end(brotliCompressSync(gzipSync('{"layers":2}')));
    });

    expect((await sendTestRequest(app, { path: '/' })).body).toEqual({ layers: 2 });
  });

  it.each(['compress', 'constructor'])('refuses the unsupported coding %s', async (coding) => {
    const app = createServer((_request, response) => {
      response.setHeader('content-encoding', coding);
      response.end('opaque');
    });

    await expect(sendTestRequest(app, { path: '/' })).rejects.toThrow(
      `Unsupported Content-Encoding: ${coding}`
    );
  });

  it('omits a header given as undefined, even one a body would set', async () => {
    const response = await sendTestRequest(echo, {
      method: 'POST',
      path: '/',
      json: { json: null },
      headers: { 'Content-Type': undefined },
    });

    expect(response.body).toMatchObject({ body: '{"json":null}' });
    expect(response.body).not.toHaveProperty('headers.content-type');
  });

  it('closes a server it started, whether or not the request succeeds', async () => {
    const answering = createServer((_request, response) => response.end('ok'));
    await sendTestRequest(answering, { path: '/' });
    expect(answering.listening).toBe(false);

    const failing = createServer((request) => request.socket.destroy());
    await expect(sendTestRequest(failing, { path: '/' })).rejects.toThrow();
    expect(failing.listening).toBe(false);
  });

  it('leaves a server the test is already running open', async () => {
    const running = createServer((_request, response) => response.end('ok'));
    await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve));
    try {
      expect((await sendTestRequest(running, { path: '/' })).text).toBe('ok');
      expect(running.listening).toBe(true);
    } finally {
      await new Promise<void>((resolve) => running.close(() => resolve()));
    }
  });

  it.runIf(ipv6Available)(
    'reaches an IPv6 listener as a server or through its bracketed URL',
    async () => {
      const running = createServer((_request, response) => response.end('ok'));
      await new Promise<void>((resolve) => running.listen(0, '::1', resolve));
      try {
        const address = running.address();
        if (!address || typeof address === 'string') {
          throw new Error('Missing IPv6 test address');
        }
        expect((await sendTestRequest(running, { path: '/' })).text).toBe('ok');
        const url = `http://[::1]:${address.port}`;
        expect((await sendTestRequest(url, { path: '/' })).text).toBe('ok');
      } finally {
        await new Promise<void>((resolve) => running.close(() => resolve()));
      }
    }
  );
});
