import { afterEach, expect, it, vi } from 'vitest';
import { callTrpcMutation, callTrpcQuery } from './trpc-transport';

const origin = 'http://127.0.0.1:3001';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('bounds an unauthenticated call when the backend stalls', async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const fetchBackend = vi.fn(
    async (_url: string, options: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        if (!options.signal) {
          resolve(Response.json({ result: { data: { json: 'unbounded' } } }));
          return;
        }
        options.signal.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        });
      })
  );
  vi.stubGlobal('fetch', fetchBackend);

  const pending = callTrpcQuery(origin, 'userSettings.get');
  deadline.abort(new Error('Request timed out'));

  await expect(pending).resolves.toEqual({ error: 'Request timed out' });
  expect(AbortSignal.timeout).toHaveBeenCalledWith(45_000);
});

it('rejects redirects for authenticated mutations while framing the request', async () => {
  const fetchBackend = vi.fn().mockRejectedValue(new Error('Unexpected redirect'));
  vi.stubGlobal('fetch', fetchBackend);

  await expect(
    callTrpcMutation(
      origin,
      'workspacePrTools.link',
      { url: 'https://github.com/a/b/pull/1' },
      {
        bearerToken: 'fixture-token',
      }
    )
  ).resolves.toEqual({ error: 'Unexpected redirect' });
  expect(fetchBackend).toHaveBeenCalledWith(
    `${origin}/api/trpc/workspacePrTools.link`,
    expect.objectContaining({
      method: 'POST',
      headers: new Headers({
        Authorization: 'Bearer fixture-token',
        'Content-Type': 'application/json',
      }),
      body: '{"json":{"url":"https://github.com/a/b/pull/1"}}',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    })
  );
});
