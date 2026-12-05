import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STALE_TIME_MS } from './query-options';
import { usePortSharing } from './use-port-sharing';

const statusQuery = vi.hoisted(() => vi.fn());
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    portShare: { getStatus: { useQuery: statusQuery } },
  },
}));

function Status() {
  return <output>{String(usePortSharing())}</output>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('remote port sharing status', () => {
  it.each([
    { data: undefined, isError: false },
    { data: undefined, isError: true },
    { data: { available: false }, isError: true },
    { data: { available: true }, isError: true },
  ])('is unknown until the server confirms it: %j', (query) => {
    vi.stubGlobal('window', { location: { hostname: 'factory.example' } });
    statusQuery.mockReturnValue(query);

    expect(renderToStaticMarkup(<Status />)).toBe('<output>undefined</output>');
    expect(statusQuery).toHaveBeenCalledWith(undefined, {
      enabled: true,
      staleTime: STALE_TIME_MS.untilInvalidated,
    });
  });

  it.each([true, false])('reports confirmed availability: %s', (available) => {
    vi.stubGlobal('window', { location: { hostname: 'factory.example' } });
    statusQuery.mockReturnValue({ data: { available }, isError: false });

    expect(renderToStaticMarkup(<Status />)).toBe(`<output>${available}</output>`);
  });
});

it.each(['localhost', '127.0.0.1', '[::1]'])(
  'keeps local links on %s after a query error',
  (hostname) => {
    vi.stubGlobal('window', { location: { hostname } });
    statusQuery.mockReturnValue({ data: undefined, isError: true });

    expect(renderToStaticMarkup(<Status />)).toBe('<output>false</output>');
    expect(statusQuery).toHaveBeenCalledWith(undefined, {
      enabled: false,
      staleTime: STALE_TIME_MS.untilInvalidated,
    });
  }
);

it('keeps server rendering independent of the disabled status query', () => {
  statusQuery.mockReturnValue({ data: undefined, isError: true });
  expect(renderToStaticMarkup(<Status />)).toBe('<output>false</output>');
  expect(statusQuery).toHaveBeenCalledWith(undefined, {
    enabled: false,
    staleTime: STALE_TIME_MS.untilInvalidated,
  });
});
