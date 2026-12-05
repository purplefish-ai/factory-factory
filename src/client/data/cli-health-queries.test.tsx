import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useCLIHealth } from './cli-health-queries';
import { QUERY_RETRY, STALE_TIME_MS } from './query-options';

const healthQuery = vi.hoisted(() => vi.fn(() => ({ data: undefined })));
vi.mock('@/client/data/trpc', () => ({
  trpc: { admin: { checkCLIHealth: { useQuery: healthQuery } } },
}));

function Reader({ recheckOnReconnect }: { recheckOnReconnect?: boolean }) {
  useCLIHealth(recheckOnReconnect === undefined ? undefined : { recheckOnReconnect });
  return null;
}

afterEach(() => {
  vi.clearAllMocks();
});

it('reads the shared check without retrying or rechecking on reconnect', () => {
  renderToStaticMarkup(<Reader />);
  expect(healthQuery).toHaveBeenCalledWith(
    { forceRefresh: false },
    {
      refetchOnReconnect: false,
      retry: QUERY_RETRY.costlyRead,
      staleTime: STALE_TIME_MS.external,
    }
  );
});

it('rechecks after a reconnect when the reader asks to', () => {
  renderToStaticMarkup(<Reader recheckOnReconnect />);
  expect(healthQuery).toHaveBeenCalledWith(
    { forceRefresh: false },
    expect.objectContaining({ refetchOnReconnect: true })
  );
});
