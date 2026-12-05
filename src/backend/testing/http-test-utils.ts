import {
  createServer,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type RequestListener,
  request,
  Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { z } from 'zod';

/**
 * What a test request reaches: an app served for that request alone, a
 * server (listened on for that request alone when it is not listening yet),
 * or the base URL of a server the test already runs.
 */
export type HttpTestTarget = RequestListener | Server | string;

export interface HttpTestRequest {
  /** Defaults to GET. */
  method?: string;
  /** Sent as written, so tests can probe unnormalized paths. */
  path: string;
  /** Appended to `path`, percent-encoded. */
  query?: Record<string, string>;
  /**
   * Sent exactly as given, including Host, Origin and fetch metadata. A name
   * whose value is undefined is not sent, even where a body would set it.
   */
  headers?: Readonly<Record<string, string | undefined>>;
  /** Sent as application/json. */
  json?: unknown;
  /** Sent as application/x-www-form-urlencoded, as an HTML form posts it. */
  form?: Record<string, string>;
  /** Sent as multipart/form-data. */
  multipart?: Record<string, string>;
}

export interface HttpTestResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** The body with any Content-Encoding removed. */
  bytes: Buffer;
  text: string;
  /** The parsed body of a JSON response; undefined for any other type. */
  body: unknown;
}

/**
 * Sends one HTTP request with `node:http`. Unlike `fetch`, it sends exactly
 * the headers a test sets: `fetch` drops Host and adds Sec-Fetch-Mode, both of
 * which the request-trust gates read. A server this starts is always closed,
 * whether or not the request succeeds.
 */
export async function sendTestRequest(
  target: HttpTestTarget,
  options: HttpTestRequest
): Promise<HttpTestResponse> {
  const { endpoint, close } = await reach(target);
  try {
    return await exchange(endpoint, options);
  } finally {
    await close();
  }
}

interface Endpoint {
  /** A hostname or an IP literal, without IPv6 brackets. */
  hostname: string;
  port: number;
}

/** Where a client reaches a listener: its own address, or loopback for a wildcard. */
function connectableEndpoint(address: AddressInfo): Endpoint {
  const wildcard = { '0.0.0.0': '127.0.0.1', '::': '::1' }[address.address];
  return { hostname: wildcard ?? address.address, port: address.port };
}

function noop(): Promise<void> {
  return Promise.resolve();
}

async function reach(target: HttpTestTarget): Promise<{
  endpoint: Endpoint;
  close: () => Promise<void>;
}> {
  if (typeof target === 'string') {
    const url = new URL(target);
    return {
      endpoint: {
        hostname: url.hostname.replace(/^\[(.*)\]$/, '$1'),
        port: Number(url.port || 80),
      },
      close: noop,
    };
  }
  const server = target instanceof Server ? target : createServer(target);
  const running = server.address();
  if (running && typeof running !== 'string') {
    return { endpoint: connectableEndpoint(running), close: noop };
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  if (!address || typeof address === 'string') {
    await close();
    throw new Error('Test server has no TCP address');
  }
  return { endpoint: connectableEndpoint(address), close };
}

async function encodeBody(
  options: HttpTestRequest
): Promise<{ contentType: string; bytes: Buffer } | undefined> {
  if (options.json !== undefined) {
    return {
      contentType: 'application/json',
      bytes: Buffer.from(JSON.stringify(options.json)),
    };
  }
  if (options.form) {
    return {
      contentType: 'application/x-www-form-urlencoded',
      bytes: Buffer.from(new URLSearchParams(options.form).toString()),
    };
  }
  if (options.multipart) {
    const formData = new FormData();
    for (const [name, value] of Object.entries(options.multipart)) {
      formData.append(name, value);
    }
    // Response serializes FormData with the boundary named in its Content-Type.
    const encoded = new Response(formData);
    return {
      contentType: encoded.headers.get('content-type') ?? 'multipart/form-data',
      bytes: Buffer.from(await encoded.arrayBuffer()),
    };
  }
  return undefined;
}

function withQuery(path: string, query: Record<string, string> | undefined): string {
  if (!query) {
    return path;
  }
  const encoded = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${path}${path.includes('?') ? '&' : '?'}${encoded}`;
}

const decoders = new Map<string, (bytes: Buffer) => Buffer>([
  ['br', brotliDecompressSync],
  ['gzip', gunzipSync],
  ['x-gzip', gunzipSync],
  ['deflate', inflateSync],
  ['identity', (bytes) => bytes],
]);

/** Undoes each listed Content-Encoding, last applied first. */
function decode(bytes: Buffer, contentEncoding: string | undefined): Buffer {
  if (bytes.length === 0 || !contentEncoding) {
    return bytes;
  }
  const codings = contentEncoding
    .split(',')
    .map((coding) => coding.trim().toLowerCase())
    .filter((coding) => coding !== '');
  return codings.reduceRight((decoded, coding) => {
    const decoder = decoders.get(coding);
    if (!decoder) {
      throw new Error(`Unsupported Content-Encoding: ${coding}`);
    }
    return decoder(decoded);
  }, bytes);
}

function parseJsonBody(headers: IncomingHttpHeaders, text: string): unknown {
  const mediaType = headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (text === '' || !/^application\/(?:[\w.-]+\+)?json$/.test(mediaType)) {
    return undefined;
  }
  return z.json().parse(JSON.parse(text));
}

async function exchange(endpoint: Endpoint, options: HttpTestRequest): Promise<HttpTestResponse> {
  const body = await encodeBody(options);
  const headers: OutgoingHttpHeaders = {};
  if (body) {
    headers['content-type'] = body.contentType;
    headers['content-length'] = body.bytes.length;
  }
  // A header the test sets replaces the default of the same name; undefined removes it.
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === undefined) {
      delete headers[name.toLowerCase()];
    } else {
      headers[name.toLowerCase()] = value;
    }
  }

  const { status, responseHeaders, raw } = await new Promise<{
    status: number;
    responseHeaders: IncomingHttpHeaders;
    raw: Buffer;
  }>((resolve, reject) => {
    const outgoing = request(
      {
        hostname: endpoint.hostname,
        port: endpoint.port,
        method: options.method ?? 'GET',
        path: withQuery(options.path, options.query),
        headers,
        // A fresh connection per request leaves no idle socket holding a server open.
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            responseHeaders: response.headers,
            raw: Buffer.concat(chunks),
          })
        );
      }
    );
    outgoing.on('error', reject);
    outgoing.end(body?.bytes);
  });

  const bytes = decode(raw, responseHeaders['content-encoding']);
  const text = bytes.toString('utf8');
  return {
    status,
    headers: responseHeaders,
    bytes,
    text,
    body: parseJsonBody(responseHeaders, text),
  };
}
