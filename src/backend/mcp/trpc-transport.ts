import { z } from 'zod';

const trpcResponseSchema = z.object({
  result: z.object({ data: z.object({ json: z.unknown() }).optional() }).optional(),
  error: z
    .object({
      message: z.string().optional(),
      json: z
        .object({
          message: z.string().optional(),
          data: z.object({ code: z.string() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

type TrpcOptions = { bearerToken: string };

async function callTrpc(
  baseUrl: string,
  path: string,
  method: 'GET' | 'POST',
  input: unknown,
  options?: TrpcOptions
): Promise<{ result?: unknown; error?: string; errorCode?: string }> {
  try {
    const payload = JSON.stringify({ json: input });
    const inputParam =
      method === 'GET' && input !== undefined ? `?input=${encodeURIComponent(payload)}` : '';
    const url = `${baseUrl}/api/trpc/${path}${inputParam}`;
    const headers = new Headers();
    if (method === 'POST') {
      headers.set('Content-Type', 'application/json');
    }
    if (options) {
      headers.set('Authorization', `Bearer ${options.bearerToken}`);
    }
    const res = await fetch(url, {
      method,
      headers,
      ...(method === 'POST' ? { body: payload } : {}),
      ...(options ? { redirect: 'error' } : {}),
      signal: AbortSignal.timeout(45_000),
    });
    const body = trpcResponseSchema.parse(await res.json());
    if (!res.ok || body.error) {
      return {
        error: body.error?.json?.message ?? body.error?.message ?? `HTTP ${res.status}`,
        errorCode: body.error?.json?.data?.code,
      };
    }
    return { result: body.result?.data?.json };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export function callTrpcMutation(
  baseUrl: string,
  path: string,
  input: unknown,
  options?: TrpcOptions
) {
  return callTrpc(baseUrl, path, 'POST', input, options);
}

export function callTrpcQuery(
  baseUrl: string,
  path: string,
  input?: unknown,
  options?: TrpcOptions
) {
  return callTrpc(baseUrl, path, 'GET', input, options);
}
